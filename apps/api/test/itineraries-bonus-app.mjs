import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getConnectionToken, MongooseModule } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { configureApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { AccountsModule } from '../dist/modules/accounts/accounts.module.js';
import { AccountsService } from '../dist/modules/accounts/accounts.service.js';
import { ItinerariesModule } from '../dist/modules/itineraries/itineraries.module.js';
import { UnconfiguredFxRatesProvider } from '../dist/modules/itineraries/fx-rates.provider.js';
import { ITINERARY_BOOKING_FACTS } from '../dist/modules/itineraries/booking-links.ports.js';
import { ITINERARY_FLIGHT_SEARCH, ITINERARY_HOTEL_SEARCH } from '../dist/modules/itineraries/travel-search.ports.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

/*
 * ITN-27/28 test application: the real Accounts and Itineraries modules on a disposable in-memory database. The
 * Flights/Hotels booking facts are a TEST-ONLY stand-in (a map the test controls) that records every read and asserts
 * it runs inside the caller's transaction. The real owner adapters are exercised separately through createApplication.
 */
export const headers = { 'Content-Type': 'application/json', Origin: 'http://localhost:3000' };

export function createBookingFacts() {
  const bookings = new Map();
  const reads = [];
  return {
    bookings, reads,
    put(kind, ownerId, status, totalMinor, bookingReference) {
      const bookingId = new Types.ObjectId().toHexString();
      bookings.set(`${kind}:${bookingId}`, { bookingKind: kind, bookingId, ownerId, status, totalMinor, currency: 'EGP', bookingReference, refundedMinor: 0 });
      return bookingId;
    },
    setStatus(kind, bookingId, status) { bookings.set(`${kind}:${bookingId}`, { ...bookings.get(`${kind}:${bookingId}`), status }); },
    port: {
      async readBooking(kind, bookingId, scope) {
        assert.ok(scope, 'booking facts must be read in the caller transaction');
        reads.push(`${kind}:${bookingId}`);
        return bookings.get(`${kind}:${bookingId}`) ?? null;
      },
    },
  };
}

function cookies(response) { return response.headers.getSetCookie().map(value => value.split(';')[0]).join('; '); }

export async function seedReference(connection) {
  for (const model of Object.values(connection.models)) await model.createIndexes();
  await connection.models.Country.collection.insertMany([{ _id: 'EG', name: 'Egypt', currencyCode: 'EGP' }, { _id: 'FR', name: 'France', currencyCode: 'EUR' }]);
  await connection.models.City.collection.insertMany([{ _id: 'cairo', name: 'Cairo', countryCode: 'EG' }, { _id: 'paris', name: 'Paris', countryCode: 'FR' }]);
  await connection.models.SupportedCurrency.collection.insertMany([
    { _id: 'USD', name: 'US Dollar', fractionDigits: 2 }, { _id: 'EUR', name: 'Euro', fractionDigits: 2 }, { _id: 'EGP', name: 'Egyptian Pound', fractionDigits: 2 },
  ]);
}

/** A complete USD-based snapshot for every supported currency, so summaries convert without the provider. */
export async function seedRates(connection, rates) {
  const fetchedAt = new Date(Date.now() - 60_000);
  await connection.collection('exchangeRateSnapshots').insertOne({
    _id: new Types.ObjectId(), baseCurrency: 'USD', cacheDay: fetchedAt.toISOString().slice(0, 10), rateDate: fetchedAt, fetchedAt, provider: 'FXRatesAPI', createdAt: fetchedAt,
    rates: Object.fromEntries(Object.entries(rates).map(([code, rate]) => [code, Types.Decimal128.fromString(rate)])),
  });
}

export function apiClient(base) {
  const auth = (path, body) => fetch(`${base}/api/auth/${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  const api = {
    async signIn(name, email) {
      const registered = await auth('register', { name, email, password: 'travel12345', consent: true });
      assert.equal(registered.status, 201);
      const login = await auth('login', { email, password: 'travel12345' });
      assert.equal(login.status, 200);
      return { id: (await registered.json()).id, cookie: cookies(login) };
    },
    async adminSignIn() { const login = await auth('login', { email: 'admin@example.com', password: 'AdminPassword123' }); return { cookie: cookies(login) }; },
    call(method, path, body, user, key) {
      return fetch(`${base}/api${path}`, { method, headers: { ...headers, ...(user ? { Cookie: user.cookie } : {}), ...(key ? { 'Idempotency-Key': key } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    },
    async setCurrency(user, name, preferredCurrency) {
      const response = await api.call('PATCH', '/users/me', { name, phone: null, preferredCurrency }, user);
      assert.equal(response.status, 200);
    },
    async trip(user, startDate, days) {
      const created = await api.call('POST', '/itineraries', { title: `Trip ${randomUUID().slice(0, 8)}`, countryCodes: ['EG', 'FR'], startDate }, user, `t-${randomUUID()}`);
      assert.equal(created.status, 201);
      const trip = await created.json();
      const dayIds = [];
      for (const day of days) {
        const response = await api.call('POST', `/itineraries/${trip.id}/days`, day, user, `d-${randomUUID()}`);
        assert.equal(response.status, 201);
        dayIds.push((await response.json()).id);
      }
      return { id: trip.id, dayIds };
    },
  };
  return api;
}

/** The composed application with the booking-facts stand-in; the travel searches are unused stand-ins. */
export async function startBonusApp(facts) {
  const database = await startTestDatabase();
  const config = readConfig(testEnvironment(database));
  const accounts = AccountsModule.register(config);
  const unused = async () => { throw new Error('travel search is not part of this scenario'); };
  const standIns = { imports: [], providers: [
    { provide: ITINERARY_HOTEL_SEARCH, useValue: { searchStays: unused } },
    { provide: ITINERARY_FLIGHT_SEARCH, useValue: { searchFlights: unused } },
    { provide: ITINERARY_BOOKING_FACTS, useValue: facts.port },
  ] };
  const itineraries = ItinerariesModule.compose(accounts, { provider: new UnconfiguredFxRatesProvider(), clock: { now: () => new Date() }, retryPolicy: { maxAttempts: 1, delayMilliseconds: 1, maxDelayMilliseconds: 1 } }, standIns);
  class TestRootModule {}
  Module({ imports: [MongooseModule.forRoot(database.uri, { dbName: database.databaseName, autoIndex: false, autoCreate: false }), accounts, itineraries] })(TestRootModule);
  const app = await NestFactory.create(TestRootModule, { logger: ['error'], abortOnError: false, rawBody: true, bodyParser: false });
  configureApplication(app, config);
  await app.listen(0, '127.0.0.1');
  const connection = app.get(getConnectionToken());
  await seedReference(connection);
  await app.get(AccountsService).seedAdministrator('admin@example.com', 'AdminPassword123');
  return { database, app, connection, api: apiClient(await app.getUrl()), close: async () => { await app.close(); await database.server.stop(); } };
}
