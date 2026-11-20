import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before, after, test } from 'node:test';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getConnectionToken, MongooseModule } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { configureApplication, createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { AccountsModule } from '../dist/modules/accounts/accounts.module.js';
import { AccountsService } from '../dist/modules/accounts/accounts.service.js';
import { ItinerariesModule } from '../dist/modules/itineraries/itineraries.module.js';
import { UnconfiguredFxRatesProvider } from '../dist/modules/itineraries/fx-rates.provider.js';
import { ITINERARY_FLIGHT_SEARCH, ITINERARY_HOTEL_SEARCH } from '../dist/modules/itineraries/travel-search.ports.js';
import { ITINERARY_BOOKING_FACTS } from '../dist/modules/itineraries/booking-links.ports.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

const headers = { 'Content-Type': 'application/json', Origin: 'http://localhost:3000' };
const hotelPage = { items: [{ id: 'owner-hotel', name: 'Owned by Hotels' }], page: 1, pageSize: 10, total: 1 };
const flightResult = { outbound: { items: [{ id: 'owner-flight' }], page: 1, pageSize: 10, total: 1 }, return: null };
/** Stand-ins for the proposed Hotels and Flights operations: they record exactly what Itineraries asks for. */
const recorded = { hotels: [], flights: [] };
const travel = {
  hotels: { searchStays: async request => { recorded.hotels.push(request); return hotelPage; } },
  flights: { searchFlights: async request => { recorded.flights.push(request); return flightResult; } },
};

async function seedReference(connection) {
  for (const model of Object.values(connection.models)) await model.createIndexes();
  await connection.models.Country.collection.insertMany([{ _id: 'EG', name: 'Egypt', currencyCode: 'EGP' }, { _id: 'FR', name: 'France', currencyCode: 'EUR' }, { _id: 'IT', name: 'Italy', currencyCode: 'EUR' }]);
  await connection.models.City.collection.insertMany([{ _id: 'cairo', name: 'Cairo', countryCode: 'EG' }, { _id: 'paris', name: 'Paris', countryCode: 'FR' }, { _id: 'rome', name: 'Rome', countryCode: 'IT' }]);
  await connection.models.Airport.collection.insertMany([
    { _id: 'CAI', name: 'Cairo International', cityId: 'cairo', countryCode: 'EG', timeZone: 'Africa/Cairo' },
    { _id: 'SPX', name: 'Sphinx International', cityId: 'cairo', countryCode: 'EG', timeZone: 'Africa/Cairo' },
    { _id: 'CDG', name: 'Charles de Gaulle', cityId: 'paris', countryCode: 'FR', timeZone: 'Europe/Paris' },
  ]);
}
function client(base) {
  const cookieOf = response => response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  const auth = (path, body) => fetch(`${base}/api/auth/${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  return {
    async signIn(name, email) {
      assert.equal((await auth('register', { name, email, password: 'travel12345', consent: true })).status, 201);
      const login = await auth('login', { email, password: 'travel12345' });
      return { cookie: cookieOf(login) };
    },
    async adminSignIn() { const login = await auth('login', { email: 'admin@example.com', password: 'AdminPassword123' }); return { cookie: cookieOf(login) }; },
    call(method, path, body, user, key) {
      return fetch(`${base}/api${path}`, { method, headers: { ...headers, ...(user ? { Cookie: user.cookie } : {}), ...(key ? { 'Idempotency-Key': key } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    },
  };
}
async function trip(api, user, startDate, cityIds) {
  const created = await (await api.call('POST', '/itineraries', { title: `Trip ${randomUUID().slice(0, 8)}`, countryCodes: ['EG', 'FR', 'IT'], startDate }, user, `t-${randomUUID()}`)).json();
  const days = [];
  for (const cityId of cityIds) days.push(await (await api.call('POST', `/itineraries/${created.id}/days`, { cityId }, user, `d-${randomUUID()}`)).json());
  return { id: created.id, days };
}

let composed, real;
before(async () => {
  const database = await startTestDatabase();
  const config = readConfig(testEnvironment(database));
  const accounts = AccountsModule.register(config);
  const standIns = { imports: [], providers: [{ provide: ITINERARY_HOTEL_SEARCH, useValue: travel.hotels }, { provide: ITINERARY_FLIGHT_SEARCH, useValue: travel.flights }, { provide: ITINERARY_BOOKING_FACTS, useValue: { readBooking: async () => null } }] };
  const itineraries = ItinerariesModule.compose(accounts, { provider: new UnconfiguredFxRatesProvider(), clock: { now: () => new Date() }, retryPolicy: { maxAttempts: 1, delayMilliseconds: 1, maxDelayMilliseconds: 1 } }, standIns);
  class TestRootModule {}
  Module({ imports: [MongooseModule.forRoot(database.uri, { dbName: database.databaseName, autoIndex: false, autoCreate: false }), accounts, itineraries] })(TestRootModule);
  const app = await NestFactory.create(TestRootModule, { logger: ['error'], abortOnError: false, rawBody: true, bodyParser: false });
  configureApplication(app, config);
  await app.listen(0, '127.0.0.1');
  await seedReference(app.get(getConnectionToken()));
  composed = { database, app, api: client(await app.getUrl()) };
  composed.owner = await composed.api.signIn('Owner', 'owner@example.com');
  composed.other = await composed.api.signIn('Other', 'other@example.com');

  const realDatabase = await startTestDatabase();
  const realApp = await createApplication(readConfig(testEnvironment(realDatabase)));
  await realApp.listen(0, '127.0.0.1');
  await seedReference(realApp.get(getConnectionToken()));
  real = { database: realDatabase, app: realApp, api: client(await realApp.getUrl()) };
  real.owner = await real.api.signIn('Owner', 'owner@example.com');
  real.other = await real.api.signIn('Other', 'other@example.com');
  await realApp.get(AccountsService).seedAdministrator('admin@example.com', 'AdminPassword123');
  real.admin = await real.api.adminSignIn();
});
after(async () => {
  for (const side of [composed, real]) if (side) { await side.app.close(); await side.database.server.stop(); }
});

/** A registered user turned into the given provider's moderator, signed in (the owners' own test pattern). */
async function providerModerator(side, role, kind, providerId) {
  const email = `${kind.toLowerCase()}-mod-${randomUUID().slice(0, 8)}@example.com`;
  const user = await side.api.signIn('Moderator', email);
  await side.app.get(getConnectionToken()).collection('users').updateOne({ emailNormalized: email }, { $set: { role, moderatorAssignment: { kind, providerId: new Types.ObjectId(providerId) }, registrationConsent: null } });
  return user;
}
const post = async (side, path, body, user) => {
  const response = await side.api.call('POST', path, body, user, `k-${randomUUID()}`);
  assert.equal(response.status, 201, `${path}: ${await response.clone().text()}`);
  return response.json();
};
const put = async (side, path, body, user) => assert.equal((await side.api.call('PUT', path, body, user)).status, 200, path);

/** A configured hotel in the city with one double room available on the nights [startDate, endDate). */
async function hotelWithNights(side, name, cityId, countryCode, startDate, endDate) {
  const hotel = await post(side, '/hotels', { name, address: '1 Street', description: 'Test hotel', cityId, countryCode, starClass: 4, amenities: ['WiFi'] }, side.admin);
  const moderator = await providerModerator(side, 'HotelModerator', 'Hotel', hotel.id);
  await put(side, `/hotels/${hotel.id}/policies`, { checkInTime: '14:00', checkOutTime: '11:00', tiers: [{ daysBefore: 7, refundPercentage: 100 }] }, moderator);
  const room = await post(side, `/hotels/${hotel.id}/rooms`, { roomNumber: '101', type: 'Double', bedCount: 1, maxOccupancy: 2, nightlyPriceUsdMinor: 10000 }, moderator);
  await post(side, `/hotels/${hotel.id}/rooms/${room.id}/availability`, { ranges: [{ startDate, endDate }] }, moderator);
  return hotel.id;
}

test('ITN-25 acceptance (real Hotels search): a city group finds exactly the hotels free from its first day to the day after its last', async () => {
  const side = real;
  const { api, owner } = side;
  const fullStay = await hotelWithNights(side, 'Cairo two nights', 'cairo', 'EG', '2030-03-01', '2030-03-03');
  await hotelWithNights(side, 'Cairo one night short', 'cairo', 'EG', '2030-03-01', '2030-03-02');
  await hotelWithNights(side, 'Paris hotel', 'paris', 'FR', '2030-03-01', '2030-03-10');
  const { id, days } = await trip(api, owner, '2030-03-01', ['cairo', 'cairo', 'paris']);
  const response = await api.call('GET', `/itineraries/${id}/hotels?groupFirstDayId=${days[0].id}&guests=2`, undefined, owner);
  assert.equal(response.status, 200, await response.clone().text());
  const page = await response.json();
  // Check-in 1 March and check-out 3 March need the nights of 1 and 2 March: the one-night-short hotel and the other city are excluded.
  assert.deepEqual(page.items.map(item => item.id), [fullStay], 'only the hotel free for the whole derived stay');
  const direct = await (await api.call('GET', '/hotels/search?cityId=cairo&checkInDate=2030-03-01&checkOutDate=2030-03-03&guests=2&rooms=1')).json();
  assert.deepEqual(page, direct, 'the result is the Hotels search for the derived city and dates, unchanged');
});

test('ITN-26 acceptance (real Flights search): flights go to every airport of the first-day city on the derived dates', async () => {
  const side = real;
  const { api, owner } = side;
  const airline = await post(side, '/airlines', { name: 'Itinerary Air', code: 'IA' }, side.admin);
  const moderator = await providerModerator(side, 'AirlineModerator', 'Airline', airline.id);
  await put(side, `/airlines/${airline.id}/baggage-policy`, { extraBagUnitPriceUsdMinor: 3000, maxExtraBagCount: 2 }, moderator);
  await put(side, `/airlines/${airline.id}/cancellation-policy`, { tiers: [{ daysBefore: 7, refundPercentage: 100 }] }, moderator);
  const flight = async (number, from, to, date) => {
    const created = await post(side, '/flights', { flightNumber: number, departureAirportCode: from, arrivalAirportCode: to, departureLocal: { date, time: '10:00' }, arrivalLocal: { date, time: '14:00' } }, moderator);
    await post(side, `/flights/${created.id}/cabins`, { cabinClass: 'Economy', capacity: 5, fareUsdMinor: 20000, freeBagCount: 1, maxBagWeightKg: 23 }, moderator);
    return created.id;
  };
  const withinCairo = await flight('IA207', 'CAI', 'SPX', '2030-03-01');
  const toCairo = await flight('IA201', 'CDG', 'CAI', '2030-03-01');
  const toSphinx = await flight('IA202', 'CDG', 'SPX', '2030-03-01');
  await flight('IA203', 'CDG', 'CAI', '2030-03-02');
  const home = await flight('IA205', 'CAI', 'CDG', '2030-03-03');
  await flight('IA206', 'SPX', 'CDG', '2030-03-04');
  const { id } = await trip(api, owner, '2030-03-01', ['cairo', 'cairo', 'paris']);
  const ids = slice => slice.items.map(item => item.id).sort();
  const roundTrip = await api.call('GET', `/itineraries/${id}/flights?originAirportCode=CDG&trip=RoundTrip&passengerCount=1`, undefined, owner);
  assert.equal(roundTrip.status, 200, await roundTrip.clone().text());
  const result = await roundTrip.json();
  assert.deepEqual(ids(result.outbound), [toCairo, toSphinx].sort(), 'outbound on the start date to both Cairo airports, not the next day');
  assert.deepEqual(ids(result.return), [home], 'return on the last day\'s date from a Cairo airport');
  const oneWay = await (await api.call('GET', `/itineraries/${id}/flights?originAirportCode=CDG&trip=OneWay&passengerCount=1&outboundDate=2030-03-02`, undefined, owner)).json();
  assert.equal(oneWay.return, null);
  assert.equal(oneWay.outbound.total, 1, 'an explicit outbound date replaces the default');

  const sameCity = await api.call('GET', `/itineraries/${id}/flights?originAirportCode=CAI&trip=OneWay&passengerCount=1`, undefined, owner);
  assert.equal(sameCity.status, 200, await sameCity.clone().text());
  assert.deepEqual(ids((await sameCity.json()).outbound), [withinCairo]);

  const paris = await trip(api, owner, '2030-03-01', ['paris']);
  const noDistinctAirport = await api.call('GET', `/itineraries/${paris.id}/flights?originAirportCode=CDG&trip=OneWay&passengerCount=1`, undefined, owner);
  assert.equal(noDistinctAirport.status, 400);
  assert.equal((await noDistinctAirport.json()).code, 'SAME_AIRPORTS');
});

test('ITN-25/26: the real application lets only the itinerary owner search', async () => {
  const { api, owner, other, admin } = real;
  const { id, days } = await trip(api, owner, '2030-03-01', ['cairo', 'paris']);
  const hotels = `/itineraries/${id}/hotels?groupFirstDayId=${days[0].id}&guests=2`;
  const flights = `/itineraries/${id}/flights?originAirportCode=CDG&trip=OneWay&passengerCount=1`;
  for (const path of [hotels, flights]) {
    assert.equal((await api.call('GET', path)).status, 401, `guest: ${path}`);
    assert.equal((await api.call('GET', path, undefined, admin)).status, 403, `administrator: ${path}`);
    assert.equal((await api.call('GET', path, undefined, other)).status, 404, `another user: ${path}`);
    assert.equal((await api.call('GET', path, undefined, owner)).status, 200, `owner: ${path}`);
  }
});

test('ITN-25 acceptance: a city group searches hotels from its first day to the day after its last day', async () => {
  const { api, owner } = composed;
  const { id, days } = await trip(api, owner, '2027-05-30', ['cairo', 'cairo', 'paris', 'cairo']);
  recorded.hotels.length = 0;
  const page = await api.call('GET', `/itineraries/${id}/hotels?groupFirstDayId=${days[0].id}&guests=3&rooms=2&page=2`, undefined, owner);
  assert.equal(page.status, 200);
  assert.deepEqual(await page.json(), hotelPage, 'the Hotels result is passed through unchanged');
  await api.call('GET', `/itineraries/${id}/hotels?groupFirstDayId=${days[2].id}&guests=1`, undefined, owner);
  await api.call('GET', `/itineraries/${id}/hotels?groupFirstDayId=${days[3].id.toUpperCase()}&guests=1`, undefined, owner);
  assert.deepEqual(recorded.hotels, [
    { cityId: 'cairo', checkInDate: '2027-05-30', checkOutDate: '2027-06-01', guests: 3, rooms: 2, page: 2 },
    { cityId: 'paris', checkInDate: '2027-06-01', checkOutDate: '2027-06-02', guests: 1, rooms: 1, page: 1 },
    { cityId: 'cairo', checkInDate: '2027-06-02', checkOutDate: '2027-06-03', guests: 1, rooms: 1, page: 1 },
  ]);
  const middle = await api.call('GET', `/itineraries/${id}/hotels?groupFirstDayId=${days[1].id}&guests=1`, undefined, owner);
  assert.deepEqual([middle.status, (await middle.json()).fieldErrors.map(error => error.code)], [400, ['notGroupStart']]);
  const unknown = await api.call('GET', `/itineraries/${id}/hotels?groupFirstDayId=${new Types.ObjectId().toHexString()}&guests=1`, undefined, owner);
  assert.deepEqual([unknown.status, (await unknown.json()).fieldErrors.map(error => error.code)], [400, ['unknownDay']]);
  for (const query of [`guests=1`, `groupFirstDayId=${days[0].id}`, `groupFirstDayId=${days[0].id}&guests=0`, `groupFirstDayId=${days[0].id}&guests=1&rooms=0`, `groupFirstDayId=${days[0].id}&guests=1&extra=1`]) {
    assert.equal((await api.call('GET', `/itineraries/${id}/hotels?${query}`, undefined, owner)).status, 400, query);
  }
  assert.equal(recorded.hotels.length, 3, 'invalid requests never reach Hotels');
});

test('ITN-25: groups and dates follow a reorder of the days', async () => {
  const { api, owner } = composed;
  const { id, days } = await trip(api, owner, '2027-07-01', ['cairo', 'paris', 'cairo']);
  assert.equal((await api.call('PATCH', `/itineraries/${id}/days/reorder`, { dayIds: [days[0].id, days[2].id, days[1].id] }, owner)).status, 200);
  recorded.hotels.length = 0;
  await api.call('GET', `/itineraries/${id}/hotels?groupFirstDayId=${days[0].id}&guests=1`, undefined, owner);
  assert.deepEqual(recorded.hotels.map(request => [request.cityId, request.checkInDate, request.checkOutDate]), [['cairo', '2027-07-01', '2027-07-03']]);
  assert.equal((await api.call('GET', `/itineraries/${id}/hotels?groupFirstDayId=${days[2].id}&guests=1`, undefined, owner)).status, 400, 'the moved Cairo day now continues a group');
});

test('ITN-26 acceptance: flights go to every airport of the first-day city with dates defaulting from the itinerary', async () => {
  const { api, owner } = composed;
  const { id } = await trip(api, owner, '2027-08-10', ['cairo', 'paris', 'paris']);
  recorded.flights.length = 0;
  const round = await api.call('GET', `/itineraries/${id}/flights?originAirportCode=CDG&trip=RoundTrip&passengerCount=2&cabinClass=Business`, undefined, owner);
  assert.equal(round.status, 200);
  assert.deepEqual(await round.json(), flightResult, 'the Flights result is passed through unchanged');
  await api.call('GET', `/itineraries/${id}/flights?originAirportCode=CDG&trip=OneWay&passengerCount=1&outboundDate=2027-08-09&page=3`, undefined, owner);
  await api.call('GET', `/itineraries/${id}/flights?originAirportCode=CDG&trip=RoundTrip&passengerCount=1&outboundDate=2027-08-09&returnDate=2027-08-20`, undefined, owner);
  assert.deepEqual(recorded.flights, [
    { originAirportCode: 'CDG', destinationAirportCodes: ['CAI', 'SPX'], outboundDate: '2027-08-10', returnDate: '2027-08-12', passengerCount: 2, cabinClass: 'Business', page: 1 },
    { originAirportCode: 'CDG', destinationAirportCodes: ['CAI', 'SPX'], outboundDate: '2027-08-09', returnDate: null, passengerCount: 1, cabinClass: null, page: 3 },
    { originAirportCode: 'CDG', destinationAirportCodes: ['CAI', 'SPX'], outboundDate: '2027-08-09', returnDate: '2027-08-20', passengerCount: 1, cabinClass: null, page: 1 },
  ]);
});

test('ITN-26: invalid flight searches answer 400 or 409 and never reach Flights', async () => {
  const { api, owner } = composed;
  const { id } = await trip(api, owner, '2027-08-10', ['cairo', 'paris']);
  const empty = await trip(api, owner, '2027-08-10', []);
  const rome = await trip(api, owner, '2027-08-10', ['rome']);
  recorded.flights.length = 0;
  const cases = [
    ['originAirportCode=XXX&trip=OneWay&passengerCount=1', 400, 'unknownAirport'],
    ['originAirportCode=CDG&trip=OneWay&passengerCount=1&returnDate=2027-08-11', 400, 'oneWayReturn'],
    ['originAirportCode=CDG&trip=RoundTrip&passengerCount=1&outboundDate=2027-08-12&returnDate=2027-08-11', 400, 'returnBeforeOutbound'],
  ];
  for (const [query, status, code] of cases) {
    const response = await api.call('GET', `/itineraries/${id}/flights?${query}`, undefined, owner);
    assert.deepEqual([response.status, (await response.json()).fieldErrors.map(error => error.code)], [status, [code]], query);
  }
  for (const query of ['trip=OneWay&passengerCount=1', 'originAirportCode=CDG&trip=Both&passengerCount=1', 'originAirportCode=CDG&trip=OneWay&passengerCount=0', 'originAirportCode=CDG&trip=OneWay&passengerCount=1&cabinClass=Luxury', 'originAirportCode=CDG&trip=OneWay&passengerCount=1&outboundDate=2027-02-30']) {
    assert.equal((await api.call('GET', `/itineraries/${id}/flights?${query}`, undefined, owner)).status, 400, query);
  }
  assert.equal((await api.call('GET', `/itineraries/${empty.id}/flights?originAirportCode=CDG&trip=OneWay&passengerCount=1`, undefined, owner)).status, 409, 'no days');
  assert.equal((await api.call('GET', `/itineraries/${rome.id}/flights?originAirportCode=CDG&trip=OneWay&passengerCount=1`, undefined, owner)).status, 409, 'first-day city without an airport');
  assert.equal(recorded.flights.length, 0);
});
