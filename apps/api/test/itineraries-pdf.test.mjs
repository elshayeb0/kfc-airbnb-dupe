import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { createBookingFacts, seedRates, startBonusApp } from './itineraries-bonus-app.mjs';

const facts = createBookingFacts();
let app, api, owner, other, admin;
const key = () => `pdf-${randomUUID()}`;
const pdfOf = (tripId, user) => api.call('GET', `/itineraries/${tripId}/pdf`, undefined, user);
/** The uncompressed content streams as Latin-1 text, so each printed line is visible as a "(text) Tj" operator. */
const textOf = async response => Buffer.from(await response.arrayBuffer()).toString('latin1');
const printed = (text, line) => text.includes(`(${line}) Tj`);

before(async () => {
  app = await startBonusApp(facts);
  api = app.api;
  await seedRates(app.connection, { USD: '1', EUR: '0.5', EGP: '50' });
  owner = await api.signIn('Owner', 'owner@example.com');
  other = await api.signIn('Other', 'other@example.com');
  admin = await api.adminSignIn();
  await api.setCurrency(owner, 'Owner', 'EUR');
});
after(async () => { if (app) await app.close(); });

test('ITN-28: the owner downloads a readable PDF with every day, activity, cost, linked booking and the budget summary', async () => {
  const trip = await api.trip(owner, '2026-12-30', [{ cityId: 'cairo', notes: 'Arrive (early) and rest' }, { cityId: 'paris' }]);
  const [cairo, paris] = trip.dayIds;
  assert.equal((await api.call('POST', `/itineraries/${trip.id}/days/${cairo}/activities`, { name: 'Pyramids', description: 'Guided tour', time: '09:30', cost: { amount: '100', currency: 'EGP' } }, owner, key())).status, 201);
  assert.equal((await api.call('POST', `/itineraries/${trip.id}/days/${cairo}/activities`, { name: 'Café Riche مطعم', description: 'Dinner' }, owner, key())).status, 201);
  assert.equal((await api.call('POST', `/itineraries/${trip.id}/days/${cairo}/budgets`, { category: 'Food', amount: '10', currency: 'EUR', description: 'Snacks' }, owner, key())).status, 201);
  assert.equal((await api.call('POST', `/itineraries/${trip.id}/transport-costs`, { dayId: paris, mode: 'Flight', fromCityId: 'cairo', toCityId: 'paris', amount: '30', currency: 'USD' }, owner, key())).status, 201);
  const hotelId = facts.put('Hotel', owner.id, 'Confirmed', 20000, 'HTL-PDF00001');
  assert.equal((await api.call('POST', `/itineraries/${trip.id}/bookings`, { bookingKind: 'Hotel', bookingId: hotelId, dayId: cairo }, owner, key())).status, 201);
  const title = (await (await api.call('GET', `/itineraries/${trip.id}`, undefined, owner)).json()).title;

  const response = await pdfOf(trip.id, owner);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/pdf');
  assert.match(response.headers.get('content-disposition'), new RegExp(`attachment; filename="itinerary-${trip.id}.pdf"`));
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const text = await textOf(response);
  assert.ok(text.startsWith('%PDF-1.4') && text.trimEnd().endsWith('%%EOF'));
  for (const line of [
    title, 'Countries: Egypt, France', 'Start date: 2026-12-30', 'Days: 2',
    'Day 1 - 2026-12-30 - Cairo', 'Notes: Arrive \\(early\\) and rest', '  09:30 Pyramids - 100 EGP', '    Guided tour', '  Café Riche ????', '    Dinner',
    '  Budget: Food 10 EUR - Snacks', '  Booking: Hotel HTL-PDF00001 \\(Confirmed\\) 200.00 USD',
    'Day 2 - 2026-12-31 - Paris', '  Transport: Flight from Cairo to Paris 30 USD',
    'Budget summary in EUR', '  Food: 10.00', '  Accommodation: 100.00', '  Activities: 1.00', '  IntercityTransport: 15.00', '  Total: 126.00 EUR',
  ]) assert.ok(printed(text, line), `missing line: ${line}`);
});

test('ITN-28: a long itinerary continues on further pages without losing lines', async () => {
  const trip = await api.trip(owner, '2026-12-01', [{ cityId: 'cairo' }]);
  for (let index = 1; index <= 40; index += 1) {
    assert.equal((await api.call('POST', `/itineraries/${trip.id}/days/${trip.dayIds[0]}/activities`, { name: `Stop ${index}`, description: 'x'.repeat(150) }, owner, key())).status, 201);
  }
  const text = await textOf(await pdfOf(trip.id, owner));
  const pages = Number(/\/Type \/Pages \/Kids \[[^\]]*\] \/Count (\d+)/.exec(text)[1]);
  assert.ok(pages >= 2, `expected several pages, got ${pages}`);
  for (let index = 1; index <= 40; index += 1) assert.ok(printed(text, `  Stop ${index}`), `missing Stop ${index}`);
  assert.ok(printed(text, `    ${'x'.repeat(88)}`) && printed(text, `    ${'x'.repeat(62)}`), 'long descriptions wrap onto further lines');
});

test('ITN-28: only the owner can print; a public itinerary does not open its PDF to others', async () => {
  const trip = await api.trip(owner, '2026-12-01', [{ cityId: 'cairo', notes: 'Private note' }]);
  assert.equal((await api.call('PATCH', `/itineraries/${trip.id}`, { visibility: 'Public' }, owner)).status, 200);
  const foreign = await pdfOf(trip.id, other);
  assert.deepEqual([foreign.status, (await foreign.json()).code], [404, 'NOT_FOUND']);
  assert.equal((await pdfOf(trip.id, admin)).status, 403);
  assert.equal((await pdfOf(trip.id, null)).status, 401);
  assert.equal((await pdfOf('not-an-id', owner)).status, 400);
});

test('ITN-28: without exchange rates the PDF fails visibly instead of printing an unconverted budget', async () => {
  const trip = await api.trip(owner, '2026-12-01', [{ cityId: 'cairo' }]);
  const saved = await app.connection.collection('exchangeRateSnapshots').find({}).toArray();
  await app.connection.collection('exchangeRateSnapshots').deleteMany({});
  try {
    const response = await pdfOf(trip.id, owner);
    assert.deepEqual([response.status, (await response.json()).code], [503, 'FX_RATES_UNAVAILABLE']);
  } finally {
    await app.connection.collection('exchangeRateSnapshots').insertMany(saved);
  }
});
