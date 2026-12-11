import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { before, after, test } from 'node:test';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getConnectionToken, MongooseModule } from '@nestjs/mongoose';
import { configureApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { AccountsModule } from '../dist/modules/accounts/accounts.module.js';
import { FlightsModule } from '../dist/modules/flights/flights.module.js';
import { HotelsModule } from '../dist/modules/hotels/hotels.module.js';
import { PaymentsModule } from '../dist/modules/payments/payments.module.js';
import { ItinerariesModule } from '../dist/modules/itineraries/itineraries.module.js';
import { ownerTravelSearch } from '../dist/modules/itineraries/travel-search.ports.js';
import { FxRatesApiProvider } from '../dist/modules/itineraries/fx-rates.provider.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

const fakeKey = 'fx_test_fakeKey01';
const minute = 60 * 1000;
const headers = { 'Content-Type': 'application/json', Origin: 'http://localhost:3000' };

/** A local stand-in for FXRatesAPI's documented `GET /latest`; it counts calls and records what each call sent. */
function startFakeProvider() {
  // replies: optional per-call answers [{ delayMilliseconds, rates }] used in order before falling back to the defaults.
  const state = { mode: 'ok', calls: [], delayMilliseconds: 0, rates: { USD: 1, EUR: 0.5, EGP: 50 }, date: '2030-01-01T00:00:00.000Z', replies: [] };
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://fake');
    state.calls.push({ path: url.pathname, query: Object.fromEntries(url.searchParams), authorization: req.headers.authorization });
    const scripted = state.replies.shift();
    const reply = () => {
      if (state.mode === 'down') { res.writeHead(503); res.end('{}'); return; }
      if (state.mode === 'limited') { res.writeHead(429, { 'Retry-After': '3600' }); res.end('{}'); return; }
      if (state.mode === 'rejected') { res.writeHead(401); res.end('{"success":false}'); return; }
      const chosen = scripted?.rates ?? state.rates;
      const rates = state.mode === 'incomplete' ? { USD: 1, EUR: chosen.EUR } : chosen;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, timestamp: 0, date: state.date, base: 'USD', rates }));
    };
    setTimeout(reply, scripted?.delayMilliseconds ?? state.delayMilliseconds);
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ state, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(done => server.close(done)) })));
}

let database, provider, first, second;
const clock = { current: new Date('2030-01-01T08:00:00Z'), now() { return new Date(this.current); } };
const advance = milliseconds => { clock.current = new Date(clock.current.getTime() + milliseconds); };
const startDay = day => { clock.current = new Date(`${day}T08:00:00Z`); };

/** One API instance built from the real Itineraries module, with the fake provider URL and the shared test clock. */
async function startInstance() {
  const config = readConfig(testEnvironment(database));
  const accounts = AccountsModule.register(config);
  const hotels = HotelsModule.register(config, accounts);
  const flights = FlightsModule.register(accounts);
  const itineraries = ItinerariesModule.compose(accounts, {
    provider: new FxRatesApiProvider({ apiKey: fakeKey, baseUrl: provider.url, timeoutMilliseconds: 2_000 }),
    clock, retryPolicy: { maxAttempts: 3, delayMilliseconds: 1, maxDelayMilliseconds: 2_000 },
  }, ownerTravelSearch(hotels, flights, PaymentsModule.register(config, accounts), clock));
  class TestRootModule {}
  Module({ imports: [MongooseModule.forRoot(database.uri, { dbName: database.databaseName, autoIndex: false, autoCreate: false }), accounts, hotels, flights, itineraries] })(TestRootModule);
  const app = await NestFactory.create(TestRootModule, { logger: ['error'], abortOnError: false, rawBody: true, bodyParser: false });
  configureApplication(app, config);
  await app.listen(0, '127.0.0.1');
  return { app, base: await app.getUrl(), connection: app.get(getConnectionToken()) };
}
function cookies(response) { return response.headers.getSetCookie().map(value => value.split(';')[0]).join('; '); }
async function signIn(instance, email) {
  const post = (path, body) => fetch(`${instance.base}/api/auth/${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  assert.equal((await post('register', { name: 'Traveller', email, password: 'travel12345', consent: true })).status, 201);
  const login = await post('login', { email, password: 'travel12345' });
  assert.equal(login.status, 200);
  return cookies(login);
}
const rates = (instance, cookie) => fetch(`${instance.base}/api/fx/rates`, { headers: { ...headers, Cookie: cookie } });
const claims = () => first.connection.collection('fxRefreshClaims');
const snapshots = () => first.connection.collection('exchangeRateSnapshots');
let cookie;

before(async () => {
  database = await startTestDatabase();
  provider = await startFakeProvider();
  first = await startInstance();
  second = await startInstance();
  for (const model of Object.values(first.connection.models)) await model.createIndexes();
  await first.connection.models.SupportedCurrency.collection.insertMany([
    { _id: 'USD', name: 'US Dollar', fractionDigits: 2 }, { _id: 'EUR', name: 'Euro', fractionDigits: 2 }, { _id: 'EGP', name: 'Egyptian Pound', fractionDigits: 2 },
  ]);
  await first.connection.models.Country.collection.insertMany([{ _id: 'FR', name: 'France', currencyCode: 'EUR' }]);
  await first.connection.models.City.collection.insertMany([{ _id: 'paris', name: 'Paris', countryCode: 'FR' }]);
  cookie = await signIn(first, 'fx-traveller@example.com');
  await first.connection.collection('users').updateOne({ emailNormalized: 'fx-traveller@example.com' }, { $set: { preferredCurrency: 'USD' } });
});
after(async () => {
  for (const instance of [first, second]) if (instance) await instance.app.close();
  if (provider) await provider.close();
  if (database) await database.server.stop();
});

test('ITN-18: with no complete cache a failed refresh answers 503, and the next claim waits 15 minutes', async () => {
  startDay('2030-01-01');
  provider.state.mode = 'down';
  const failed = await rates(first, cookie);
  assert.deepEqual([failed.status, (await failed.json()).code], [503, 'FX_RATES_UNAVAILABLE']);
  assert.equal(provider.state.calls.length, 3, 'one claim makes at most three bounded HTTP attempts');
  const claim = await claims().findOne({ _id: 'FXRatesAPI:USD:2030-01-01' });
  assert.deepEqual([claim.state, claim.attemptCount, claim.lastErrorCode, claim.nextAttemptAt.toISOString()], ['Failed', 1, 'http_503', '2030-01-01T08:15:00.000Z']);
  provider.state.mode = 'ok';
  advance(14 * minute);
  assert.equal((await rates(second, cookie)).status, 503);
  assert.equal(provider.state.calls.length, 3, 'no claim before the 15 minutes have passed');
  advance(1 * minute);
  const fresh = await rates(second, cookie);
  assert.equal(fresh.status, 200);
  assert.deepEqual(await fresh.json(), {
    baseCurrency: 'USD', rates: [{ currency: 'EGP', rate: '50' }, { currency: 'EUR', rate: '0.5' }, { currency: 'USD', rate: '1' }],
    rateDate: '2030-01-01T00:00:00.000Z', cacheDay: '2030-01-01', usingCachedRates: false,
  });
  assert.equal(provider.state.calls.length, 4);
  const call = provider.state.calls[3];
  assert.deepEqual([call.path, call.query.base, call.query.currencies, call.authorization], ['/latest', 'USD', 'EGP,EUR,USD', `Bearer ${fakeKey}`]);
  assert.equal(JSON.stringify(provider.state.calls).includes('api_key'), false, 'the key never travels in the URL');
  const succeeded = await claims().findOne({ _id: 'FXRatesAPI:USD:2030-01-01' });
  assert.deepEqual([succeeded.state, succeeded.attemptCount, 'leaseToken' in succeeded], ['Succeeded', 2, false]);
});

test('ITN-18 acceptance: two API instances racing on a new UTC day make exactly one provider call', async () => {
  startDay('2030-01-02');
  provider.state.calls = [];
  provider.state.delayMilliseconds = 300;
  provider.state.rates = { USD: 1, EUR: 0.8, EGP: 40 };
  provider.state.date = '2030-01-02T00:00:00.000Z';
  const responses = await Promise.all([rates(first, cookie), rates(second, cookie), rates(first, cookie), rates(second, cookie)]);
  provider.state.delayMilliseconds = 0;
  assert.deepEqual(responses.map(response => response.status), [200, 200, 200, 200]);
  const bodies = await Promise.all(responses.map(response => response.json()));
  assert.equal(provider.state.calls.length, 1);
  assert.equal(bodies.filter(body => !body.usingCachedRates && body.cacheDay === '2030-01-02').length >= 1, true);
  for (const body of bodies.filter(item => item.usingCachedRates)) assert.equal(body.rateDate, '2030-01-01T00:00:00.000Z', 'a waiting instance serves the dated last cache');
  assert.equal(await snapshots().countDocuments({ cacheDay: '2030-01-02' }), 1);
  assert.equal((await claims().findOne({ _id: 'FXRatesAPI:USD:2030-01-02' })).attemptCount, 1);
  const later = await (await rates(second, cookie)).json();
  assert.deepEqual([later.usingCachedRates, later.rates.find(rate => rate.currency === 'EGP').rate], [false, '40']);
  assert.equal(provider.state.calls.length, 1, 'later reads that day reuse the stored snapshot');
});

test('ITN-18: during an outage the dated last cache is served, with at most three claims per UTC day', async () => {
  startDay('2030-01-03');
  provider.state.calls = [];
  provider.state.mode = 'down';
  for (let claim = 1; claim <= 3; claim += 1) {
    const body = await (await rates(first, cookie)).json();
    assert.deepEqual([body.usingCachedRates, body.cacheDay, body.rateDate], [true, '2030-01-02', '2030-01-02T00:00:00.000Z']);
    assert.equal(provider.state.calls.length, claim * 3);
    advance(15 * minute);
  }
  provider.state.mode = 'ok';
  const fourth = await (await rates(second, cookie)).json();
  assert.equal(fourth.usingCachedRates, true);
  assert.equal(provider.state.calls.length, 9, 'a fourth claim is never taken on the same day');
  assert.deepEqual(await claims().findOne({ _id: 'FXRatesAPI:USD:2030-01-03' }, { projection: { _id: 0, state: 1, attemptCount: 1 } }), { state: 'Failed', attemptCount: 3 });
});

test('ITN-18: Retry-After longer than 15 minutes delays the next claim', async () => {
  startDay('2030-01-04');
  provider.state.calls = [];
  provider.state.mode = 'limited';
  assert.equal((await (await rates(first, cookie)).json()).usingCachedRates, true);
  assert.equal(provider.state.calls.length, 1, 'a Retry-After beyond the in-claim cap is not retried within the claim');
  assert.equal((await claims().findOne({ _id: 'FXRatesAPI:USD:2030-01-04' })).nextAttemptAt.toISOString(), '2030-01-04T09:00:00.000Z');
  provider.state.mode = 'ok';
  advance(30 * minute);
  await rates(first, cookie);
  assert.equal(provider.state.calls.length, 1);
  advance(30 * minute);
  assert.equal((await (await rates(first, cookie)).json()).usingCachedRates, false);
  assert.equal(provider.state.calls.length, 2);
});

test('ITN-18: an incomplete or rejected provider answer is never published', async () => {
  startDay('2030-01-05');
  provider.state.calls = [];
  provider.state.mode = 'incomplete';
  const partial = await (await rates(first, cookie)).json();
  assert.deepEqual([partial.usingCachedRates, partial.cacheDay], [true, '2030-01-04']);
  assert.equal(await snapshots().countDocuments({ cacheDay: '2030-01-05' }), 0);
  assert.equal((await claims().findOne({ _id: 'FXRatesAPI:USD:2030-01-05' })).lastErrorCode, 'incomplete_rates');
  advance(15 * minute);
  provider.state.mode = 'rejected';
  await rates(first, cookie);
  assert.equal(provider.state.calls.length, 2, 'a 401 is not retried within the claim');
  assert.equal((await claims().findOne({ _id: 'FXRatesAPI:USD:2030-01-05' })).lastErrorCode, 'http_401');
});

test('ITN-18: an expired lease of a crashed instance is taken over and counts as a claim', async () => {
  startDay('2030-01-06');
  provider.state.calls = [];
  provider.state.mode = 'ok';
  await claims().insertOne({ _id: 'FXRatesAPI:USD:2030-01-06', state: 'Refreshing', leaseToken: randomUUID(), leaseUntil: new Date('2030-01-06T07:59:00Z'), attemptCount: 1, createdAt: new Date(), updatedAt: new Date() });
  assert.equal((await (await rates(second, cookie)).json()).usingCachedRates, false);
  assert.deepEqual(await claims().findOne({ _id: 'FXRatesAPI:USD:2030-01-06' }, { projection: { _id: 0, state: 1, attemptCount: 1 } }), { state: 'Succeeded', attemptCount: 2 });
  await claims().insertOne({ _id: 'FXRatesAPI:USD:2030-01-07', state: 'Refreshing', leaseToken: randomUUID(), leaseUntil: new Date('2030-01-07T09:00:00Z'), attemptCount: 1, createdAt: new Date(), updatedAt: new Date() });
  startDay('2030-01-07');
  assert.equal((await (await rates(first, cookie)).json()).usingCachedRates, true, 'a live lease of another instance is respected');
  assert.equal(provider.state.calls.length, 1);
});

test('ITN-18: a holder whose lease expired mid-refresh cannot publish over the instance that took the claim over', async () => {
  startDay('2030-01-09');
  provider.state.calls = [];
  provider.state.mode = 'ok';
  provider.state.date = '2030-01-09T00:00:00.000Z';
  provider.state.replies = [
    { delayMilliseconds: 600, rates: { USD: 1, EUR: 9, EGP: 99 } },
    { delayMilliseconds: 1_500, rates: { USD: 1, EUR: 0.2, EGP: 20 } },
  ];
  const stale = rates(first, cookie);
  while (provider.state.calls.length < 1) await new Promise(resolve => setTimeout(resolve, 10));
  advance(3 * minute);
  const takeover = rates(second, cookie);
  const [staleResponse, takeoverResponse] = await Promise.all([stale, takeover]);
  const [staleBody, takeoverBody] = await Promise.all([staleResponse.json(), takeoverResponse.json()]);
  assert.equal(provider.state.calls.length, 2);
  const published = await snapshots().find({ cacheDay: '2030-01-09' }).toArray();
  assert.equal(published.length, 1);
  assert.deepEqual([published[0].rates.EGP.toString(), published[0].rates.EUR.toString()], ['20', '0.2'], 'only the takeover holder publishes');
  const claim = await claims().findOne({ _id: 'FXRatesAPI:USD:2030-01-09' });
  assert.deepEqual([claim.state, claim.attemptCount, claim.snapshotId.toHexString()], ['Succeeded', 2, published[0]._id.toHexString()]);
  assert.deepEqual([takeoverBody.usingCachedRates, takeoverBody.rates.find(rate => rate.currency === 'EGP').rate], [false, '20']);
  // Fenced out, the stale holder serves whatever complete snapshot exists at that moment (an older cache), or 503 with none;
  // it never serves its own unpublished rates.
  if (staleResponse.status === 200) assert.notEqual(staleBody.rates.find(rate => rate.currency === 'EGP').rate, '99');
  else assert.deepEqual([staleResponse.status, staleBody.code], [503, 'FX_RATES_UNAVAILABLE']);
});

test('ITN-18/ITN-14: the first budget summary of a day refreshes the rates and converts with them', async () => {
  startDay('2030-01-10');
  provider.state.calls = [];
  provider.state.rates = { USD: 1, EUR: 0.25, EGP: 40 };
  provider.state.date = '2030-01-10T00:00:00.000Z';
  const send = (method, path, body) => fetch(`${first.base}/api${path}`, { method, headers: { ...headers, Cookie: cookie, 'Idempotency-Key': `fx-${randomUUID()}` }, body: body === undefined ? undefined : JSON.stringify(body) });
  const trip = await (await send('POST', '/itineraries', { title: 'Paris', countryCodes: ['FR'], startDate: '2030-02-01' })).json();
  const day = await (await send('POST', `/itineraries/${trip.id}/days`, { cityId: 'paris' })).json();
  assert.equal((await send('POST', `/itineraries/${trip.id}/days/${day.id}/budgets`, { category: 'Food', amount: '10', currency: 'EUR' })).status, 201);
  const summary = await (await fetch(`${first.base}/api/itineraries/${trip.id}/budget-summary`, { headers: { ...headers, Cookie: cookie } })).json();
  assert.deepEqual([summary.currency, summary.total, summary.rateDate, summary.usingCachedRates], ['USD', '40.00', '2030-01-10T00:00:00.000Z', false]);
  assert.equal(provider.state.calls.length, 1);
});

test('ITN-18: a new supported currency makes today’s snapshot incomplete and triggers one complete refresh', async () => {
  startDay('2030-01-11');
  provider.state.calls = [];
  provider.state.mode = 'ok';
  provider.state.rates = { USD: 1, EUR: 0.5, EGP: 50 };
  provider.state.date = '2030-01-11T00:00:00.000Z';
  assert.equal((await rates(first, cookie)).status, 200);
  await first.connection.models.SupportedCurrency.collection.insertOne({ _id: 'GBP', name: 'Pound Sterling', fractionDigits: 2 });
  provider.state.rates = { USD: 1, EUR: 0.5, EGP: 50, GBP: 0.8 };
  const response = await rates(second, cookie);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.rates.find(rate => rate.currency === 'GBP').rate, '0.8');
  assert.equal(provider.state.calls.length, 2);
  assert.equal(await snapshots().countDocuments({ cacheDay: '2030-01-11' }), 1);
  assert.equal((await claims().findOne({ _id: 'FXRatesAPI:USD:2030-01-11' })).attemptCount, 2);
});

test('ITN-18: a failed refresh preserves the incomplete snapshot until a complete replacement succeeds', async () => {
  startDay('2030-01-12');
  provider.state.mode = 'ok';
  provider.state.rates = { USD: 1, EUR: 0.5, EGP: 50, GBP: 0.8 };
  provider.state.date = '2030-01-12T00:00:00.000Z';
  assert.equal((await rates(first, cookie)).status, 200);
  const original = await snapshots().findOne({ cacheDay: '2030-01-12' });
  await first.connection.models.SupportedCurrency.collection.insertOne({ _id: 'JPY', name: 'Yen', fractionDigits: 0 });
  provider.state.mode = 'down';
  assert.equal((await rates(second, cookie)).status, 503);
  assert.equal((await snapshots().findOne({ cacheDay: '2030-01-12' }))._id.toString(), original._id.toString());
  advance(15 * minute);
  provider.state.mode = 'ok';
  provider.state.rates = { USD: 1, EUR: 0.5, EGP: 50, GBP: 0.8, JPY: 150 };
  const response = await rates(first, cookie);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).rates.find(rate => rate.currency === 'JPY').rate, '150');
  assert.equal(await snapshots().countDocuments({ cacheDay: '2030-01-12' }), 1);
});
