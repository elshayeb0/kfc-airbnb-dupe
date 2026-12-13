// Issue #82 QA walkthrough (HTL-01 to HTL-24, HTL-26, GEN-11 and the shared GEN/ACC checks in the hotel domain):
// search and filters, room selection across pages, guest assignment, moderator room and calendar management, destructive
// safeguards, reservation history, cancellation, reviews with paging, moderator replies, states and responsive layout.
// Usage from the repository root, after `npm run build --workspace @giu/api` and `npx playwright install chromium`:
//   node tools/test-browser-hotels.mjs <output-directory>
// It writes screenshots and results.json only into <output-directory>. Like tools/test-browser.mjs it uses a disposable
// in-memory MongoDB, starts the API outside the repository (so apps/api/.env is not read) and never touches shared data.
// Data comes from real HTTP calls. SIMULATED stand-ins, labelled in the results: payment confirmation and stay completion
// are written straight into the disposable database (genuine Stripe evidence belongs to #85), and the error and loading
// states are forced by request interception.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { chromium, expect } from '@playwright/test';
import { isolatedProviderEnvironment, startTestDatabase, testEnvironment } from '../apps/api/test/helpers.mjs';
import { setupCollections } from '../apps/api/dist/setup/model-registry.js';
import { seedReferenceData } from '../apps/api/dist/setup/reference-seed.js';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
if (!process.argv[2]) throw new Error('Usage: node tools/test-browser-hotels.mjs <output-directory>');
const output = resolve(process.argv[2]);
await mkdir(output, { recursive: true });
const results = [];
const record = (id, result, detail) => { results.push({ id, result, detail }); console.log(`${result} ${id}: ${detail}`); };
const ex = expect.configure({ timeout: 15000 });

async function freePort() {
  const server = createServer(); server.listen(0, 'localhost'); await once(server, 'listening');
  const { port } = server.address(); await new Promise((ok, fail) => server.close(error => error ? fail(error) : ok())); return port;
}
async function waitFor(url, child) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error(`process exited with ${child.exitCode}`);
    try { if ((await fetch(url)).ok) return; } catch (error) { if (!(error instanceof TypeError)) throw error; }
    await new Promise(ok => setTimeout(ok, 500));
  }
  throw new Error(`not ready: ${url}`);
}
async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM'); await Promise.race([once(child, 'exit'), new Promise(ok => setTimeout(ok, 5000))]);
  if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await once(child, 'exit'); }
}
const addDays = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

const runtimeDirectory = await mkdtemp(join(tmpdir(), 'giu-airbnb-hotels-'));
const database = await startTestDatabase();
assert.match(database.databaseName, /^giu_airbnb_test_[a-f0-9]{32}$/, 'disposable database only');
let connection, api, web, browser;
const logs = [];
const capture = child => { for (const stream of [child.stdout, child.stderr]) stream?.on('data', data => { logs.push(String(data)); if (logs.length > 40) logs.shift(); }); };

try {
  connection = await mongoose.createConnection(database.uri, { dbName: database.databaseName, autoIndex: false, autoCreate: false }).asPromise();
  await setupCollections(connection);
  await seedReferenceData(connection, join(repo, 'docs/requirements/reference-data.json'));
  const apiPort = await freePort(), webPort = await freePort();
  const apiOrigin = `http://localhost:${apiPort}`, webOrigin = `http://localhost:${webPort}`;
  const env = { ...process.env, ...testEnvironment(database), ...isolatedProviderEnvironment, API_PORT: String(apiPort), API_ORIGIN: apiOrigin, WEB_ORIGIN: webOrigin };
  api = spawn(process.execPath, [join(repo, 'apps/api/dist/main.js')], { cwd: runtimeDirectory, env, stdio: ['ignore', 'pipe', 'pipe'] }); capture(api);
  await waitFor(`${apiOrigin}/api/health/ready`, api);
  web = spawn(process.execPath, [join(repo, 'node_modules/next/dist/bin/next'), 'dev', '--hostname', 'localhost', '--port', String(webPort)],
    { cwd: join(repo, 'apps/web'), env: { ...process.env, NODE_ENV: 'development', API_INTERNAL_URL: apiOrigin }, stdio: ['ignore', 'pipe', 'pipe'] }); capture(web);
  await waitFor(webOrigin, web);
  execFileSync(process.execPath, [join(repo, 'apps/api/dist/setup/seed-admin.js')],
    { cwd: runtimeDirectory, env: { ...env, ADMIN_EMAIL: 'admin@example.com', ADMIN_PASSWORD: 'Admin12345' }, stdio: 'ignore' });

  // Real HTTP calls against the disposable API.
  let keyCounter = 0;
  async function call(method, path, cookie, body) {
    const response = await fetch(`${apiOrigin}/api${path}`, { method, headers: {
      Origin: webOrigin, ...(cookie ? { Cookie: cookie } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(method === 'POST' ? { 'Idempotency-Key': `hotels-${keyCounter += 1}` } : {}),
    }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null, cookie: response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ') };
  }
  const must = (result, status, label) => { assert.equal(result.status, status, `${label}: ${result.status} ${JSON.stringify(result.body)}`); return result.body; };
  const login = async (email, passwordText) => { const result = await call('POST', '/auth/login', '', { email, password: passwordText }); must(result, 200, `login ${email}`); return result.cookie; };
  const admin = await login('admin@example.com', 'Admin12345');
  const objectId = id => new mongoose.Types.ObjectId(id);

  // Synthetic users: three travellers and one moderator for each hotel.
  const password = 'Traveller12345';
  const travellers = {};
  for (const letter of ['A', 'B', 'C']) {
    const email = `hotel-traveller-${letter.toLowerCase()}@example.com`;
    must(await call('POST', '/auth/register', '', { name: `Hotel Traveller ${letter}`, email, password, consent: true }), 201, `register ${letter}`);
    travellers[letter] = { email, name: `Hotel Traveller ${letter}`, cookie: await login(email, password) };
  }
  async function moderatorFor(hotelId, name, email) {
    must(await call('POST', '/admin/moderators', admin, { name, email, role: 'HotelModerator', providerId: hotelId, temporaryPassword: 'Temporary123' }), 201, `moderator ${name}`);
    const temporary = await login(email, 'Temporary123');
    assert.equal((await call('PATCH', '/auth/change-password', temporary, { currentPassword: 'Temporary123', newPassword: 'Moderator12345' })).status, 204);
    return { email, name, cookie: await login(email, 'Moderator12345') };
  }

  // Hotels: Nile Palace (12 rooms at EGP 100) and Budget Inn (1 room at EGP 50), both configured and bookable.
  const policies = { checkInTime: '14:00', checkOutTime: '11:00', tiers: [{ daysBefore: 30, refundPercentage: 100 }, { daysBefore: 7, refundPercentage: 50 }, { daysBefore: 0, refundPercentage: 10 }] };
  async function createHotel(name, rooms, priceMinor, bookable) {
    const hotel = must(await call('POST', '/hotels', admin, { name, address: '1 Corniche, Cairo', description: `${name} on the river`, cityId: 'cairo', countryCode: 'EG', starClass: 4, amenities: ['WiFi', 'Pool', 'Breakfast', 'Parking'] }), 201, `hotel ${name}`);
    const moderator = await moderatorFor(hotel.id, `${name} Moderator`, `${name.toLowerCase().replaceAll(' ', '-')}-moderator@example.com`);
    must(await call('PUT', `/hotels/${hotel.id}/policies`, moderator.cookie, policies), 200, `policies ${name}`);
    const ids = {};
    for (const roomNumber of rooms) {
      const room = must(await call('POST', `/hotels/${hotel.id}/rooms`, moderator.cookie, { roomNumber, type: 'Double', bedCount: 1, maxOccupancy: 2, nightlyPriceMinor: priceMinor }), 201, `room ${roomNumber}`);
      must(await call('POST', `/hotels/${hotel.id}/rooms/${room.id}/availability`, moderator.cookie, { ranges: [bookable] }), 201, `availability ${roomNumber}`);
      ids[roomNumber] = room.id;
    }
    return { id: hotel.id, name, moderator, rooms: ids };
  }
  const nile = await createHotel('Nile Palace', ['101', '102', '103', '104', '105', '106', '107', '108', '109', '110', '111', '112'], 10_000, { startDate: '2030-06-01', endDate: '2030-12-01' });
  const budget = await createHotel('Budget Inn', ['201'], 5_000, { startDate: '2030-06-01', endDate: '2030-12-01' });
  const budgetRoom = budget.rooms['201'];
  // One far-off tier: Budget Inn stays quote an EGP 0 refund, so a cancellation needs no payment (genuine payments and refunds belong to #85).
  must(await call('PUT', `/hotels/${budget.id}/policies`, budget.moderator.cookie, { checkInTime: '14:00', checkOutTime: '11:00', tiers: [{ daysBefore: 3000, refundPercentage: 100 }] }), 200, 'budget policy');

  async function hold(traveller, hotel, roomNumber, checkInDate, checkOutDate) {
    const selection = { hotelId: hotel.id, checkInDate, checkOutDate, rooms: [{ roomId: hotel.rooms[roomNumber], adultCount: 1, childrenAges: [] }] };
    const preview = must(await call('POST', '/hotel-bookings/preview', traveller.cookie, selection), 200, 'preview');
    const held = must(await call('POST', '/hotel-bookings', traveller.cookie, { selection, expectedPreviewFingerprint: preview.fingerprint }), 201, 'hold');
    return held.summary.id;
  }
  // SIMULATED stand-ins: payment confirmation and stay completion are written into the disposable database.
  async function confirm(bookingId, reference) {
    await connection.collection('hotelBookings').updateOne({ _id: objectId(bookingId) }, { $set: { status: 'Confirmed', reference, confirmedAt: new Date() } });
    await connection.collection('roomNightInventory').updateMany({ bookingId: objectId(bookingId) }, { $set: { state: 'Booked', holdExpiresAt: null } });
  }
  // The collection validator requires completion after check-in, so both instants move into the past together.
  const complete = bookingId => connection.collection('hotelBookings').updateOne({ _id: objectId(bookingId) }, { $set: { effectiveCheckInAt: new Date(Date.now() - 120_000), effectiveCompletionAt: new Date(Date.now() - 60_000) } });

  // Budget Inn calendar: Booked 10-11 June, Available 12, Held 13, Available 14-15, Blocked 16, Available 17.
  const bookedBudget = await hold(travellers.A, budget, '201', '2030-06-10', '2030-06-12');
  await confirm(bookedBudget, 'HTL-QA-0001');
  await hold(travellers.A, budget, '201', '2030-06-13', '2030-06-14');
  must(await call('PATCH', `/hotels/${budget.id}/rooms/${budgetRoom}/availability`, budget.moderator.cookie, { bookableRanges: [{ startDate: '2030-06-01', endDate: '2030-12-01' }], blockedRanges: [{ startDate: '2030-06-16', endDate: '2030-06-17' }] }), 200, 'block');

  // Traveller A at Nile Palace: a Confirmed upcoming stay (cancelled later in the browser) and a Pending Payment hold.
  const upcoming = await hold(travellers.A, nile, '101', '2030-06-20', '2030-06-22');
  await confirm(upcoming, 'HTL-QA-0002');
  const pendingHold = await hold(travellers.A, nile, '102', '2030-06-25', '2030-06-26');
  // Traveller C: eleven completed stays of room 101 with real reviews, all rated 5.
  for (let index = 0; index < 11; index += 1) {
    const checkIn = addDays('2030-07-01', 3 * index);
    const stay = await hold(travellers.C, nile, '101', checkIn, addDays(checkIn, 1));
    await confirm(stay, `HTL-QA-C${String(index).padStart(3, '0')}`); await complete(stay);
    must(await call('POST', `/hotel-bookings/${stay}/review`, travellers.C.cookie, { rating: 5, body: `Wonderful stay ${index + 1}` }), 201, 'review');
  }
  // Traveller B: one completed stay, reviewed in the browser.
  const stayB = await hold(travellers.B, nile, '103', '2030-09-01', '2030-09-02');
  await confirm(stayB, 'HTL-QA-B001'); await complete(stayB);

  browser = await chromium.launch({ headless: true });
  async function signedInPage(email, passwordText, name, viewport) {
    const context = await browser.newContext({ viewport: viewport ?? { width: 1440, height: 900 } });
    const page = await context.newPage();
    await page.goto(`${webOrigin}/account`);
    await page.locator('#login-email').fill(email); await page.locator('#login-password').fill(passwordText);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    if (name.startsWith('/')) await page.waitForURL(`${webOrigin}${name}`);
    else await page.getByRole('heading', { level: 1, name, exact: true }).waitFor();
    return page;
  }
  // On failure the optional page contributes a screenshot and the visible alerts, so the cause can be read from the results.
  let evidencePages = {};
  async function check(id, detail, work) {
    try { await work(); record(id, 'PASS', detail); } catch (error) {
      let evidence = '';
      for (const [name, page] of Object.entries(evidencePages)) {
        const alerts = await page.locator('[role="alert"]').allTextContents().catch(() => []);
        await page.screenshot({ path: join(output, `FAIL-${id}-${name}.png`), fullPage: true }).catch(() => undefined);
        evidence += ` | ${name} ${page.url().replace(webOrigin, '')} alerts=${JSON.stringify(alerts.map(text => text.trim()).filter(Boolean))}`;
      }
      record(id, 'FAIL', String(error.message ?? error).split('\n').slice(0, 4).join(' | ') + evidence);
    }
  }
  const stayQuery = '&checkInDate=2030-08-10&checkOutDate=2030-08-12&guests=2&rooms=1';
  const searchUrl = extra => `${webOrigin}/hotels?cityId=cairo${stayQuery}${extra ?? ''}`;
  const cards = page => page.locator('article').filter({ has: page.getByRole('link', { name: /^View rooms at / }) });

  const guest = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  const travellerA = await signedInPage(travellers.A.email, password, travellers.A.name);
  const travellerB = await signedInPage(travellers.B.email, password, travellers.B.name);
  const nileModerator = await signedInPage(nile.moderator.email, 'Moderator12345', '/hotels/manage');
  const budgetModerator = await signedInPage(budget.moderator.email, 'Moderator12345', '/hotels/manage');
  evidencePages = { travellerA, travellerB, nileModerator, budgetModerator };

  // H1/H2/H3 search, filters, sorting, invalid dates and details.
  await check('H1-search-sort-filter', 'HTL-11/12: both hotels are listed; price sorting, price filter and rating filter change the list as expected', async () => {
    await guest.goto(searchUrl());
    await ex(guest.getByRole('status').filter({ hasText: 'available for this stay' })).toHaveText('2 properties available for this stay');
    await ex(cards(guest)).toHaveCount(2);
    await guest.goto(searchUrl('&sort=PriceAsc')); await ex(cards(guest).first()).toContainText('Budget Inn');
    await guest.goto(searchUrl('&sort=PriceDesc')); await ex(cards(guest).first()).toContainText('Nile Palace');
    await guest.goto(searchUrl('&minNightlyPriceMinor=6000')); await ex(cards(guest)).toHaveCount(1); await ex(cards(guest).first()).toContainText('Nile Palace');
    await guest.goto(searchUrl('&minRating=4&sort=RatingDesc')); await ex(cards(guest)).toHaveCount(1); await ex(cards(guest).first()).toContainText('Nile Palace');
    await guest.goto(searchUrl());
    const filters = guest.getByRole('complementary', { name: 'Hotel filters' });
    await filters.locator('summary').filter({ hasText: 'Sort by' }).click();
    await filters.getByLabel('Sort by').selectOption('PriceAsc');
    await guest.getByRole('button', { name: /^Apply filters/ }).click();
    await guest.waitForURL(/sort=PriceAsc/);
    await ex(cards(guest).first()).toContainText('Budget Inn');
  });
  await check('H2-no-match-and-invalid-dates', 'HTL-11/GEN-02/GEN-04: a stay no hotel can serve reads "No stays match this search."; reversed dates show an error at the field', async () => {
    await guest.goto(`${webOrigin}/hotels?cityId=cairo&checkInDate=2030-08-10&checkOutDate=2030-08-12&guests=40&rooms=1`);
    await ex(guest.getByRole('heading', { name: 'No stays match this search.' })).toBeVisible();
    await guest.goto(`${webOrigin}/hotels?cityId=cairo&checkInDate=2030-08-12&checkOutDate=2030-08-10&guests=2&rooms=1`);
    await ex(guest.locator('[role="alert"]').first()).toBeVisible();
  });
  await check('H3-details-and-policies', 'HTL-02/09/10: the details page shows the profile, amenities, check-in and check-out times and the cancellation tiers', async () => {
    await guest.goto(`${webOrigin}/hotels/${nile.id}?${stayQuery.slice(1)}`);
    await ex(guest.getByRole('heading', { level: 1, name: 'Nile Palace' })).toBeVisible();
    await ex(guest.getByRole('list', { name: 'Amenities' })).toContainText('Pool');
    await guest.getByText('Stay and cancellation policies').click();
    await ex(guest.getByText('Check-in 14:00 · Check-out 11:00')).toBeVisible();
    await ex(guest.getByText('30 or more days before check-in · 100% refund')).toBeVisible();
    await ex(guest.getByText('7 or more days before check-in · 50% refund')).toBeVisible();
  });

  // H4/H5 room selection across pages (twelve free rooms), keyboard use, guest assignment and totals.
  const detailUrl = `${webOrigin}/hotels/${nile.id}?${stayQuery.slice(1)}#rooms`;
  await check('H4-room-selection-paging', 'HTL-15/GEN-05: twelve free rooms show 10 then 2; a selected room stays selected across pages; selection works from the keyboard', async () => {
    await travellerA.goto(detailUrl);
    const region = travellerA.getByRole('region', { name: 'Choose your room.', exact: true });
    await ex(region.getByRole('button', { name: /^(Select|Remove) room / })).toHaveCount(10);
    await ex(region.getByText('12 available')).toBeVisible();
    const first = region.getByRole('button', { name: /^Select room / }).first();
    const label = (await first.textContent()).trim();
    await first.focus(); await travellerA.keyboard.press('Enter');
    await ex(region.getByRole('button', { name: label.replace('Select', 'Remove') })).toHaveAttribute('aria-pressed', 'true');
    await region.getByRole('button', { name: 'Next' }).click();
    await ex(region.getByRole('button', { name: /^(Select|Remove) room / })).toHaveCount(2);
    await region.getByRole('button', { name: 'Previous' }).click();
    await ex(region.getByRole('button', { name: label.replace('Select', 'Remove') })).toHaveAttribute('aria-pressed', 'true');
    await ex(travellerA.getByRole('complementary', { name: 'Stay selection summary' })).toContainText('Selected rooms1');
  });
  await check('H5-guests-and-total', 'HTL-16: a valid single-room assignment previews exactly nights x price (the over-capacity inline feedback is recorded separately as H5b)', async () => {
    const guestsForm = travellerA.locator('#room-guests');
    const adults = guestsForm.getByLabel('Adults');
    await adults.fill('3');
    await guestsForm.getByRole('button', { name: 'Preview reservation' }).click();
    await check('H5b-over-capacity-feedback', 'GEN-02: over-capacity input retains the value and shows associated inline feedback', async () => {
      const message = 'The assigned guests exceed this room’s maximum occupancy.';
      await ex(adults.locator('..').getByText(message, { exact: true })).toBeVisible();
      await ex(adults).toHaveValue('3');
      await ex(adults).toHaveAttribute('aria-invalid', 'true');
      assert.equal(await adults.evaluate(input => (input.getAttribute('aria-describedby') ?? '').split(' ').some(id => document.getElementById(id)?.textContent === 'The assigned guests exceed this room’s maximum occupancy.')), true);
      await ex(travellerA.getByRole('heading', { name: 'Review your reservation' })).toHaveCount(0);
    });
    await adults.fill('1');
    await guestsForm.getByRole('button', { name: 'Preview reservation' }).click();
    await ex(travellerA.getByRole('heading', { name: 'Review your reservation' })).toBeVisible();
    await ex(travellerA.locator('section').filter({ has: travellerA.getByRole('heading', { name: 'Review your reservation' }) }).locator('p').filter({ hasText: 'Booking total' })).toContainText('EGP 200.00');
    await ex(travellerA.getByRole('button', { name: 'Hold rooms and continue to payment' })).toBeVisible();
  });
  await check('H6-guest-login-return', 'ACC-10: a guest is offered "Sign in to reserve rooms" and returns to the same hotel and dates after login', async () => {
    await guest.goto(detailUrl);
    await guest.getByRole('link', { name: 'Sign in to reserve rooms' }).click();
    await guest.locator('#login-email').fill(travellers.B.email); await guest.locator('#login-password').fill(password);
    await guest.getByRole('button', { name: 'Sign in', exact: true }).click();
    await guest.waitForURL(url => url.pathname === `/hotels/${nile.id}` && url.search.includes('checkInDate=2030-08-10'));
    await ex(guest.getByRole('region', { name: 'Choose your room.', exact: true })).toBeVisible();
  });

  // H7/H8 moderator room management, calendar and destructive safeguards (Budget Inn).
  await check('H7-moderator-calendar', 'HTL-08: the moderator calendar shows Booked (with the reservation reference), Available, Held and Blocked nights', async () => {
    await budgetModerator.goto(`${webOrigin}/hotels/manage`);
    await ex(budgetModerator.getByRole('heading', { name: /Rooms & availability/ })).toBeVisible();
    await budgetModerator.getByLabel('Start date').fill('2030-06-10');
    await budgetModerator.getByLabel('End date (exclusive)').fill('2030-06-18');
    await budgetModerator.getByRole('button', { name: 'View room calendar' }).click();
    for (const text of ['2030-06-10 · Booked', '2030-06-11 · Booked', '2030-06-12 · Available', '2030-06-13 · Held', '2030-06-16 · Blocked', '2030-06-17 · Available']) await ex(budgetModerator.getByText(text)).toBeVisible();
    await ex(budgetModerator.getByText('Reference HTL-QA-0001').first()).toBeVisible();
    const bookedCell = budgetModerator.locator('li').filter({ hasText: '2030-06-10 · Booked' });
    await ex(bookedCell.getByText('Room 201', { exact: true })).toBeVisible();
    await ex(bookedCell).not.toContainText(budgetRoom);
  });
  await check('H8-room-validation-and-safeguards', 'HTL-03/06/GEN-03: a duplicate room number is rejected at its field with values kept; deleting a reserved room needs the confirmation box and is then refused', async () => {
    await budgetModerator.getByText('Add a room').click();
    const create = budgetModerator.locator('details').filter({ hasText: 'Add a room' });
    await create.getByLabel('Room name or number').fill('201'); await create.getByLabel('Room type').fill('Single');
    await create.getByLabel('Bed count').fill('1'); await create.getByLabel('Maximum occupancy').fill('1'); await create.getByLabel('Nightly price (EGP)').fill('40');
    await create.getByRole('button', { name: 'Create room' }).click();
    await ex(create.getByLabel('Room name or number')).toHaveAttribute('aria-invalid', 'true');
    await ex(create.getByLabel('Room name or number')).toHaveValue('201');
    await budgetModerator.getByRole('button', { name: 'Manage room' }).first().click();
    await budgetModerator.getByText('Delete room', { exact: true }).first().click();
    const deletion = budgetModerator.locator('details').filter({ hasText: 'Permanently delete this room.' });
    const deleteRequests = [];
    budgetModerator.on('request', request => { if (request.method() === 'DELETE' && request.url().includes('/rooms/')) deleteRequests.push(request.url()); });
    await deletion.getByRole('button', { name: 'Delete room' }).click();
    await budgetModerator.waitForTimeout(500);
    assert.equal(deleteRequests.length, 0, 'no request without the confirmation box');
    await deletion.getByRole('checkbox').check();
    await deletion.getByRole('button', { name: 'Delete room' }).click();
    await ex(deletion.locator('[role="alert"]')).toBeVisible();
    assert.equal(deleteRequests.length, 1, 'one refused request after confirming');
  });

  // H9/H10 reservation history and cancellation (Traveller A).
  await check('H9-history-groups', 'HTL-20/GEN-04: the history lists reservations, filters by group, and an empty group reads "No reservations in this group."', async () => {
    await travellerA.goto(`${webOrigin}/hotels/bookings`);
    const history = travellerA.getByRole('region', { name: 'Hotel reservation history' });
    await ex(history.getByRole('listitem')).toHaveCount(4);
    await history.getByLabel('Reservation group').selectOption('Upcoming');
    await ex(history.getByText('Reference HTL-QA-0002')).toBeVisible();
    await history.getByLabel('Reservation group').selectOption('Cancelled');
    await ex(history.getByText('No reservations in this group.')).toBeVisible();
    await history.getByLabel('Reservation group').selectOption('PendingPayment');
    await ex(history.getByRole('listitem')).toHaveCount(2);
  });
  await check('H10-cancel-confirmed', 'HTL-21/GEN-03/GEN-11: cancelling needs a dialog showing the refund and a confirmation; Escape keeps the reservation; confirming sets Cancelled (refund is a recorded intent, no genuine Stripe)', async () => {
    await travellerA.goto(`${webOrigin}/hotels/bookings/${upcoming}`);
    await ex(travellerA.getByText('Hotel reservation · Confirmed')).toBeVisible();
    await travellerA.getByRole('button', { name: 'Review cancellation' }).click();
    const dialog = travellerA.getByRole('dialog');
    await ex(dialog.getByText('Cancel the entire reservation?')).toBeVisible();
    await ex(dialog.getByText(/Quoted refund/)).toContainText('EGP 200.00');
    await travellerA.keyboard.press('Escape');
    await ex(dialog).toBeHidden();
    await ex(travellerA.getByText('Hotel reservation · Confirmed')).toBeVisible();
    await ex(travellerA.getByRole('button', { name: 'Review cancellation' })).toBeFocused();
    // The cancellation itself runs on the Budget Inn stay, whose policy quotes EGP 0 (a positive refund needs a genuine payment: #85).
    await travellerA.goto(`${webOrigin}/hotels/bookings/${bookedBudget}`);
    await ex(travellerA.getByText('Hotel reservation · Confirmed')).toBeVisible();
    await travellerA.getByRole('button', { name: 'Review cancellation' }).click();
    await ex(dialog.getByText(/Quoted refund/)).toContainText('EGP 0.00');
    await dialog.getByRole('button', { name: 'Confirm cancellation' }).click();
    await travellerA.waitForTimeout(500);
    await ex(travellerA.getByText('Hotel reservation · Confirmed')).toBeVisible();
    await dialog.getByRole('checkbox').check();
    await dialog.getByRole('button', { name: 'Confirm cancellation' }).click();
    await ex(travellerA.getByText('Hotel reservation · Cancelled')).toBeVisible();
    await ex(travellerA.getByText(/Refund amount EGP\s+0\.00/)).toBeVisible();
  });
  await check('H10b-cancelled-group', 'HTL-20: the cancelled reservation now appears under Cancelled', async () => {
    await travellerA.goto(`${webOrigin}/hotels/bookings`);
    const history = travellerA.getByRole('region', { name: 'Hotel reservation history' });
    await history.getByLabel('Reservation group').selectOption('Cancelled');
    await ex(history.getByRole('listitem')).toHaveCount(1);
  });

  // H11 moderator reservation list and role access.
  await check('H11-moderator-list-and-access', 'HTL-22/ACC-11: the moderator sees the hotel reservations with guest and status; a traveller does not get the management page', async () => {
    await nileModerator.goto(`${webOrigin}/hotels/manage`);
    const list = nileModerator.locator('#property-reservations');
    await ex(list.getByText('Page 1 of 2')).toBeVisible();
    const seen = [await list.innerText()];
    await list.getByRole('button', { name: 'Next' }).click();
    await ex(list.getByText('Page 2 of 2')).toBeVisible();
    seen.push(await list.innerText());
    for (const traveller of Object.values(travellers)) assert.ok(seen.join('\n').includes(traveller.name), `${traveller.name} appears in the moderator list`);
    await travellerA.goto(`${webOrigin}/hotels/manage`);
    await ex(travellerA.getByRole('heading', { name: /Rooms & availability/ })).toHaveCount(0);
    await ex(travellerA.getByRole('heading', { name: 'Property reservations' })).toHaveCount(0);
  });

  // H12 reviews (create, edit, delete, paging) and H13 moderator reply.
  await check('H12-review-lifecycle', 'HTL-23/24/GEN-05/GEN-03: a completed stay can be reviewed, edited and deleted (with confirmation); reviews page 10 then the rest, newest first', async () => {
    await travellerB.goto(`${webOrigin}/hotels/bookings/${stayB}`);
    await ex(travellerB.getByRole('heading', { name: 'Review your stay' })).toBeVisible();
    await travellerB.getByLabel('Rating').selectOption('4');
    await travellerB.getByLabel('Review (optional)').fill('Lovely rooms, quiet nights.');
    await travellerB.getByRole('button', { name: 'Publish review' }).click();
    await ex(travellerB.getByText('Your review was published.')).toBeVisible();
    await travellerB.goto(`${webOrigin}/hotels/${nile.id}`);
    const reviews = travellerB.locator('section.panel').filter({ has: travellerB.getByRole('heading', { name: 'Guest reviews' }) });
    await ex(reviews.locator('article.comment')).toHaveCount(10);
    await ex(reviews.getByText('Page 1 of 2')).toBeVisible();
    const mine = reviews.locator('article.comment').filter({ hasText: travellers.B.name });
    await ex(mine).toHaveCount(1);
    await ex(reviews.locator('article.comment').first()).toContainText(travellers.B.name);
    await mine.getByText('Manage your review').click();
    await mine.getByLabel('Rating').selectOption('2');
    await mine.getByRole('button', { name: 'Save review' }).click();
    await ex(mine.getByRole('heading', { name: new RegExp(`^2 / 5 · ${travellers.B.name}`) })).toBeVisible();
    if (!(await mine.getByRole('checkbox').isVisible())) await mine.getByText('Manage your review').click();
    await mine.getByRole('checkbox').check();
    await mine.getByRole('button', { name: 'Delete review' }).click();
    await ex(reviews.locator('article.comment').filter({ hasText: travellers.B.name })).toHaveCount(0);
    await ex(reviews.locator('article.comment')).toHaveCount(10);
    await reviews.getByRole('button', { name: 'Next' }).click();
    await ex(reviews.locator('article.comment')).toHaveCount(1);
    await ex(reviews.getByText('Page 2 of 2')).toBeVisible();
  });
  await check('H13-moderator-reply', 'HTL-26: the assigned moderator replies once to a review and the reply is shown; another hotel\'s moderator and travellers get no reply control', async () => {
    await nileModerator.goto(`${webOrigin}/hotels/${nile.id}`);
    const first = nileModerator.locator('article.comment').first();
    await first.getByText('Reply as the hotel').click();
    await first.getByLabel('Reply').fill('Thank you for staying with us.');
    await first.getByRole('button', { name: 'Publish reply' }).click();
    await ex(first.getByText('Reply from the hotel')).toBeVisible();
    await ex(first.getByText('Thank you for staying with us.')).toBeVisible();
    await ex(first.getByText('Reply as the hotel')).toHaveCount(0);
    await budgetModerator.goto(`${webOrigin}/hotels/${nile.id}`);
    await ex(budgetModerator.locator('article.comment').first()).toBeVisible();
    await ex(budgetModerator.getByText('Reply as the hotel')).toHaveCount(0);
    await travellerA.goto(`${webOrigin}/hotels/${nile.id}`);
    await ex(travellerA.locator('article.comment').first()).toBeVisible();
    await ex(travellerA.getByText('Reply as the hotel')).toHaveCount(0);
    const report = travellerA.getByRole('button', { name: 'Report review', exact: true }).first();
    await ex(report).toHaveAttribute('data-aero-button', 'product');
    await ex(report).toHaveAttribute('data-aero-tone', 'secondary');
    assert.ok(await report.evaluate(button => Number.parseFloat(getComputedStyle(button).paddingInlineStart) > 0), 'report action has product padding');
    await report.click();
    const reportForm = travellerA.getByRole('form', { name: 'Report review' });
    await ex(reportForm.getByLabel('Reason')).toBeFocused();
    await reportForm.getByRole('button', { name: 'Cancel' }).click();
    await ex(report).toBeFocused();
  });

  // H14 forced error and loading states (SIMULATED responses).
  await check('H14-error-and-loading', 'GEN-04/GEN-16: a forced 500 shows its message in an alert; a forced delay shows "Loading…" until the results arrive (SIMULATED responses)', async () => {
    const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
    await page.route('**/api/hotels/search*', route => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'SYNTHETIC_FAILURE', message: 'Synthetic failure' }) }));
    await page.goto(searchUrl());
    await ex(page.getByRole('alert').filter({ hasText: 'Synthetic failure' })).toBeVisible();
    await page.unroute('**/api/hotels/search*');
    await page.route('**/api/hotels/search*', async route => { await new Promise(ok => setTimeout(ok, 1500)); await route.continue(); });
    await page.goto(searchUrl());
    await ex(page.getByText('Loading…').first()).toBeVisible();
    await ex(cards(page)).toHaveCount(2);
  });

  // H15 responsive layout, phone menu and screenshots.
  for (const width of [1440, 768, 390]) {
    await check(`H15-layout-${width}`, `GEN-14/15/17: search results, hotel details and reservations have no horizontal overflow at ${width}px; screenshots saved`, async () => {
      const page = await (await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 } })).newPage();
      await page.goto(`${webOrigin}/account`);
      await page.locator('#login-email').fill(travellers.A.email); await page.locator('#login-password').fill(password);
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await page.getByRole('heading', { level: 1, name: travellers.A.name, exact: true }).waitFor();
      for (const [label, url, ready] of [
        ['search', searchUrl(), () => ex(cards(page)).toHaveCount(2)],
        ['hotel', `${webOrigin}/hotels/${nile.id}?${stayQuery.slice(1)}#rooms`, () => ex(page.getByRole('region', { name: 'Choose your room.', exact: true })).toBeVisible()],
        ['reservations', `${webOrigin}/hotels/bookings`, () => ex(page.getByRole('region', { name: 'Hotel reservation history' }).getByRole('listitem').first()).toBeVisible()],
      ]) {
        await page.goto(url); await ready();
        const sizes = await page.evaluate(() => ({ viewport: document.documentElement.clientWidth, document: document.documentElement.scrollWidth, body: document.body.scrollWidth }));
        assert.ok(Math.max(sizes.document, sizes.body) <= sizes.viewport + 1, `${label} overflows: ${JSON.stringify(sizes)}`);
        await page.screenshot({ path: join(output, `hotels-${label}-${width}.png`), fullPage: true });
      }
      if (width === 390) {
        const toggle = page.locator('.aero-menu-toggle');
        await toggle.focus(); await page.keyboard.press('Enter');
        await ex(toggle).toHaveAttribute('aria-expanded', 'true');
        await ex(page.getByRole('navigation').getByRole('link', { name: 'Hotels' }).first()).toBeVisible();
        await page.screenshot({ path: join(output, 'hotels-menu-open-390.png') });
      }
    });
  }

  // ---- Review round: the remaining hotel scenarios (N1 to N7). They run last so earlier checks see the original data.
  const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const laterStay = (from, to, guests) => `checkInDate=${from}&checkOutDate=${to}&guests=${guests}&rooms=1`;
  const editorFor = page => page.locator('div.panel').filter({ has: page.getByRole('heading', { name: 'Manage room' }) });
  // Opens the moderator's room editor using its human-readable room number and status.
  async function manageRoomFromCell(page, startDate, endDate, roomNumber, label) {
    await page.goto(`${webOrigin}/hotels/manage`);
    await page.getByLabel('Start date').fill(startDate); await page.getByLabel('End date (exclusive)').fill(endDate);
    await page.getByRole('button', { name: 'View room calendar' }).click();
    const cell = page.locator('li').filter({ has: page.getByText('Room ' + roomNumber, { exact: true }) }).filter({ hasText: label });
    const pager = page.getByRole('button', { name: 'Next' }).first();
    await ex(page.locator('li').filter({ hasText: /· (Available|Booked|Held|Blocked)/ }).first()).toBeVisible();
    while (!(await cell.count()) && await pager.isEnabled()) { await pager.click(); await page.waitForTimeout(400); }
    await cell.getByRole('button', { name: 'Manage room' }).click();
    await ex(editorFor(page)).toBeVisible();
    await ex(editorFor(page).getByText('Room ' + roomNumber, { exact: true })).toBeVisible();
    return editorFor(page);
  }
  // Saving remounts parts of the page and collapses its details sections, so each step opens its section only when it is closed.
  async function openSection(scope, summaryText) {
    const summary = scope.locator('summary').filter({ hasText: summaryText }).first();
    if (!(await summary.evaluate(node => node.parentElement.open))) await summary.click();
  }
  async function saveRoomStatus(editor, status) {
    await openSection(editor, 'Edit room details');
    await editor.getByLabel('Status').selectOption(status);
    await editor.getByRole('button', { name: 'Save room changes' }).click();
  }
  const nileDetail = (from, to, guests) => `${webOrigin}/hotels/${nile.id}?${laterStay(from, to, guests)}#rooms`;

  await check('N1-moderator-profile-and-photos', 'HTL-01/GEN-08: the assigned moderator edits the profile, uploads and removes photos; the changes persist and show on the public page', async () => {
    const page = nileModerator;
    await page.goto(`${webOrigin}/hotels/manage`);
    await page.getByText('Edit property', { exact: true }).click();
    const edit = page.locator('details').filter({ hasText: 'Edit property' }).first();
    await edit.getByLabel('Hotel name').fill('Nile Palace Revised');
    await edit.getByLabel('Description').fill('A revised description written by the assigned moderator.');
    await edit.getByLabel('Amenities, one per line').fill('WiFi\nPool\nSpa');
    await edit.getByRole('button', { name: 'Save property' }).click();
    await ex(page.getByRole('heading', { level: 1, name: 'Nile Palace Revised' })).toBeVisible();
    await page.reload();
    await ex(page.getByRole('heading', { level: 1, name: 'Nile Palace Revised' })).toBeVisible();
    await page.getByText('Edit property', { exact: true }).click();
    await ex(page.getByLabel('Description')).toHaveValue('A revised description written by the assigned moderator.');
    const photos = page.locator('details').filter({ hasText: 'Property photography' });
    await openSection(page, 'Property photography');
    await photos.getByLabel(/^Property photograph/).setInputFiles({ name: 'not-an-image.png', mimeType: 'image/png', buffer: Buffer.from('this is plain text, not an image') });
    await photos.getByRole('button', { name: 'Upload photo' }).click();
    await ex(photos.locator('[role="alert"]').first()).toBeVisible();
    await ex(page.getByText('Property photography (0/5)')).toBeVisible();
    for (let count = 1; count <= 5; count += 1) {
      await openSection(page, 'Property photography');
      await photos.getByLabel(/^Property photograph/).setInputFiles({ name: `photo-${count}.png`, mimeType: 'image/png', buffer: tinyPng });
      await photos.getByRole('button', { name: 'Upload photo' }).click();
      await ex(page.getByText(`Property photography (${count}/5)`)).toBeVisible();
    }
    await ex(photos.getByRole('button', { name: 'Upload photo' })).toHaveCount(0);
    await guest.goto(`${webOrigin}/hotels/${nile.id}`);
    await ex(guest.getByRole('heading', { level: 1, name: 'Nile Palace Revised' })).toBeVisible();
    await ex(guest.getByText('A revised description written by the assigned moderator.')).toBeVisible();
    await ex(guest.getByRole('listitem').filter({ hasText: 'Spa' }).first()).toBeVisible();
    await ex(guest.getByRole('img', { name: /Nile Palace Revised, photo 1/ })).toBeVisible();
    await ex(guest.getByText('Photo 1 of 5')).toBeVisible();
    for (let remaining = 5; remaining > 1; remaining -= 1) {
      await openSection(page, 'Property photography');
      await photos.getByRole('button', { name: 'Remove photo 1' }).click();
      await page.waitForTimeout(300);
      await ex(page.getByText(`Property photography (${remaining}/5)`)).toBeVisible();
      await photos.getByRole('checkbox').first().check();
      await photos.getByRole('button', { name: 'Remove photo 1' }).click();
      await ex(page.getByText(`Property photography (${remaining - 1}/5)`)).toBeVisible();
    }
    await guest.goto(`${webOrigin}/hotels/${budget.id}`);
    await ex(guest.getByText('No property photos available.')).toBeVisible();
    await openSection(page, 'Edit property');
    await edit.getByLabel('Hotel name').fill('Nile Palace');
    await edit.getByRole('button', { name: 'Save property' }).click();
    await ex(page.getByRole('heading', { level: 1, name: 'Nile Palace', exact: true })).toBeVisible();
  });

  await check('N1b-profile-amenities-roundtrip', 'HTL-01: saving an unrelated property change preserves each amenity', async () => {
    const page = nileModerator;
    await page.goto(`${webOrigin}/hotels/manage`);
    await openSection(page, 'Edit property');
    const expected = 'WiFi\nPool\nSpa';
    await ex(page.locator('textarea[name="amenities"]')).toHaveValue(expected);
    await guest.goto(`${webOrigin}/hotels/${nile.id}`);
    const amenityList = guest.getByRole('list', { name: 'Amenities' });
    await ex(amenityList.getByRole('listitem')).toHaveText(['WiFi', 'Pool', 'Spa']);
  });

  await check('N2-room-management-rejections', 'HTL-05/06: the moderator edits a room, blocks nights and deactivates a free room; blocking or deactivating a room with confirmed or pending reservations is rejected and changes nothing', async () => {
    const page = nileModerator;
    let editor = await manageRoomFromCell(page, '2030-06-20', '2030-06-21', '101', 'Booked');
    await openSection(editor, 'Edit room details');
    await editor.getByLabel('Room type').fill('Deluxe Suite');
    await editor.getByRole('button', { name: 'Save room changes' }).click();
    await ex(editor.getByText('Updated room 101.')).toBeVisible();
    await openSection(editor, 'Replace availability and blocks');
    await editor.getByRole('button', { name: 'Add bookable range' }).click();
    const bookable = editor.getByRole('group', { name: 'Bookable' });
    await bookable.getByLabel('From').fill('2030-06-01'); await bookable.getByLabel('Until (exclusive)').fill('2030-12-01');
    await editor.getByRole('button', { name: 'Add blocked range' }).click();
    const blocked = editor.getByRole('group', { name: 'Blocked' });
    await blocked.getByLabel('From').fill('2030-06-20'); await blocked.getByLabel('Until (exclusive)').fill('2030-06-21');
    await editor.getByRole('checkbox', { name: /Replace all existing ranges/ }).check();
    await editor.getByRole('button', { name: 'Replace all ranges' }).click();
    await ex(editor.locator('[role="alert"]').first()).toContainText('2030-06-20');
    await saveRoomStatus(editor, 'Deactivated');
    await ex(editor.locator('[role="alert"]').filter({ hasText: 'confirmed or pending reservations' })).toBeVisible();
    await page.getByLabel('Start date').fill('2030-06-20'); await page.getByLabel('End date (exclusive)').fill('2030-06-21');
    await page.getByRole('button', { name: 'View room calendar' }).click();
    await ex(page.locator('li').filter({ has: page.getByText('Room 101', { exact: true }) }).filter({ hasText: '2030-06-20 · Booked' })).toBeVisible();
    editor = await manageRoomFromCell(page, '2030-06-25', '2030-06-26', '102', 'Held');
    await saveRoomStatus(editor, 'Deactivated');
    await ex(editor.locator('[role="alert"]').filter({ hasText: 'confirmed or pending reservations' })).toBeVisible();
    editor = await manageRoomFromCell(page, '2030-06-30', '2030-07-01', '112', 'Available');
    await openSection(editor, 'Replace availability and blocks');
    await editor.getByRole('button', { name: 'Add bookable range' }).click();
    const freeBookable = editor.getByRole('group', { name: 'Bookable' });
    await freeBookable.getByLabel('From').fill('2030-06-01'); await freeBookable.getByLabel('Until (exclusive)').fill('2030-12-01');
    await editor.getByRole('button', { name: 'Add blocked range' }).click();
    const freeBlocked = editor.getByRole('group', { name: 'Blocked' });
    await freeBlocked.getByLabel('From').fill('2030-06-30'); await freeBlocked.getByLabel('Until (exclusive)').fill('2030-07-01');
    await editor.getByRole('checkbox', { name: /Replace all existing ranges/ }).check();
    await editor.getByRole('button', { name: 'Replace all ranges' }).click();
    await ex(editor.getByText('Calendar updated.')).toBeVisible();
    await ex(page.locator('li').filter({ has: page.getByText('Room 112', { exact: true }) }).filter({ hasText: '2030-06-30 · Blocked' })).toBeVisible();
    await saveRoomStatus(editor, 'Deactivated');
    await ex(editor.getByText('Updated room 112.')).toBeVisible();
    await travellerA.goto(nileDetail('2030-08-10', '2030-08-12', 2));
    await ex(travellerA.getByRole('region', { name: 'Choose your room.', exact: true }).getByText('11 available')).toBeVisible();
  });

  await check('N3-price-preservation-in-the-ui', 'HTL-05/16: after the moderator reprices rooms in the UI, the existing confirmed and pending reservations keep their accepted price while a new quote uses the new price', async () => {
    const page = nileModerator;
    for (const [roomNumber, startDate, endDate, label] of [['101', '2030-06-20', '2030-06-21', 'Booked'], ['102', '2030-06-25', '2030-06-26', 'Held']]) {
      const editor = await manageRoomFromCell(page, startDate, endDate, roomNumber, label);
      await openSection(editor, 'Edit room details');
      await editor.getByLabel('Nightly price (EGP)').fill('300');
      await editor.getByRole('button', { name: 'Save room changes' }).click();
      await ex(editor.getByText(`Updated room ${roomNumber}.`)).toBeVisible();
    }
    for (const bookingId of [upcoming, pendingHold]) {
      await travellerA.goto(`${webOrigin}/hotels/bookings/${bookingId}`);
      const details = travellerA.getByRole('heading', { name: 'Reservation details' }).locator('..');
      await ex(details).toContainText('nights at EGP 100.00');
    }
    await travellerA.goto(`${webOrigin}/hotels/bookings/${upcoming}`);
    await ex(travellerA.getByText(/EGP\s+200\.00/).first()).toBeVisible();
    await travellerA.goto(nileDetail('2030-11-10', '2030-11-12', 1));
    const region = travellerA.getByRole('region', { name: 'Choose your room.', exact: true });
    await ex(region.getByText('11 available')).toBeVisible();
    await ex(region.locator('article').first()).toBeVisible();
    const room101 = region.locator('article').filter({ hasText: 'Room 101' });
    if (!(await room101.count())) await region.getByRole('button', { name: 'Next' }).click();
    await ex(room101).toContainText('EGP 300.00');
    await ex(room101).toContainText('EGP 600.00 for your stay');
    await room101.getByRole('button', { name: /^Select room 101/ }).click();
    await region.getByRole('button', { name: 'Preview reservation' }).click();
    await ex(travellerA.getByRole('heading', { name: 'Review your reservation' }).locator('..').locator('p').filter({ hasText: 'Booking total' })).toContainText('EGP 600.00');
  });

  await check('N4-booking-summary-times', 'HTL-09: the accepted check-in and check-out times appear in the reservation preview, on the reservation details page and at checkout, not only on the hotel details page', async () => {
    const times = 'Check-in 14:00 · Check-out 11:00';
    await travellerA.goto(nileDetail('2030-11-14', '2030-11-16', 1));
    const region = travellerA.getByRole('region', { name: 'Choose your room.', exact: true });
    await region.getByRole('button', { name: /^Select room 104/ }).click();
    await region.getByRole('button', { name: 'Preview reservation' }).click();
    await ex(travellerA.getByRole('heading', { name: 'Review your reservation' }).locator('..')).toContainText(times);
    await travellerA.goto(`${webOrigin}/hotels/bookings/${upcoming}`);
    await ex(travellerA.getByRole('heading', { name: 'Reservation details' }).locator('..')).toContainText(times);
    await travellerA.goto(`${webOrigin}/checkout/Hotel/${pendingHold}`);
    await ex(travellerA.getByText(times)).toBeVisible();
  });

  await check('N5-guest-assignment-rules', 'HTL-16/GEN-02: a reservation needs at least one adult (not one per room); invalid children ages are refused at their field with the typed values kept', async () => {
    await travellerA.goto(nileDetail('2030-11-20', '2030-11-22', 2));
    const region = travellerA.getByRole('region', { name: 'Choose your room.', exact: true });
    await region.getByRole('button', { name: /^Select room 105/ }).click();
    const form = travellerA.locator('#room-guests');
    const adults = form.getByLabel('Adults'); const ages = form.getByLabel(/^Children’s ages/);
    await adults.fill('0'); await ages.fill('4');
    await form.getByRole('button', { name: 'Preview reservation' }).click();
    await ex(form.locator('fieldset').getByText('A reservation needs at least one adult.').first()).toBeVisible();
    await ex(adults).toHaveAttribute('aria-invalid', 'true');
    await ex(adults).toHaveValue('0'); await ex(ages).toHaveValue('4');
    await adults.fill('1'); await ages.fill('abc');
    await form.getByRole('button', { name: 'Preview reservation' }).click();
    await ex(form.locator('fieldset').getByText('Enter each child’s age from 0 to 17, separated by commas.').first()).toBeVisible();
    await ex(ages).toHaveAttribute('aria-invalid', 'true');
    await ex(ages).toHaveValue('abc'); await ex(adults).toHaveValue('1');
    await ages.fill('18');
    await form.getByRole('button', { name: 'Preview reservation' }).click();
    await ex(form.locator('fieldset').getByText('Enter each child’s age from 0 to 17, separated by commas.').first()).toBeVisible();
    await ex(ages).toHaveValue('18');
    await region.getByRole('button', { name: /^Select room 106/ }).click();
    const first = form.getByRole('group', { name: 'Double · 105' });
    const second = form.getByRole('group', { name: 'Double · 106' });
    await first.getByLabel('Adults').fill('0');
    await first.getByLabel(/^Children’s ages/).fill('5');
    await second.getByLabel('Adults').fill('0');
    await form.getByRole('button', { name: 'Preview reservation' }).click();
    await ex(form.locator('fieldset').getByText('A reservation needs at least one adult.').first()).toBeVisible();
    await second.getByLabel('Adults').fill('1');
    await form.getByRole('button', { name: 'Preview reservation' }).click();
    await ex(travellerA.getByRole('heading', { name: 'Review your reservation' })).toBeVisible();
    await check('N5b-invalid-adults', 'GEN-02: negative, fractional and empty counts show associated inline errors and allow recovery', async () => {
      const input = first.getByLabel('Adults');
      for (const value of ['-1', '1.5', '']) {
        await input.fill(value);
        await form.getByRole('button', { name: 'Preview reservation' }).click();
        await ex(input.locator('..').getByText('Enter a whole number of adults.', { exact: true })).toBeVisible();
        await ex(input).toHaveValue(value);
        await ex(input).toHaveAttribute('aria-invalid', 'true');
        assert.equal(await input.evaluate(control => (control.getAttribute('aria-describedby') ?? '').split(' ').some(id => document.getElementById(id)?.textContent === 'Enter a whole number of adults.')), true);
        await ex(travellerA.getByRole('heading', { name: 'Review your reservation' })).toHaveCount(0);
      }
      await input.fill('0');
      await form.getByRole('button', { name: 'Preview reservation' }).click();
      await ex(travellerA.getByRole('heading', { name: 'Review your reservation' })).toBeVisible();
      await ex(input).not.toHaveAttribute('aria-invalid', 'true');
    });
  });

  await check('N6a-keyboard-focus-visible', 'GEN-14/GEN-16: keyboard Tab order on the hotel search page reaches controls that all show a visible focus indicator', async () => {
    await guest.goto(searchUrl()); await ex(cards(guest)).toHaveCount(2);
    await guest.locator('body').click({ position: { x: 2, y: 2 } });
    const stops = []; const lacking = [];
    for (let step = 0; step < 35; step += 1) {
      await guest.keyboard.press('Tab');
      const info = await guest.evaluate(() => {
        const element = document.activeElement; if (!element || element === document.body) return null;
        const style = getComputedStyle(element);
        const visible = (style.outlineStyle !== 'none' && Number.parseFloat(style.outlineWidth) > 0) || style.boxShadow !== 'none';
        return { tag: element.tagName, name: (element.getAttribute('aria-label') ?? element.textContent ?? '').trim().slice(0, 30), visible };
      });
      if (info) { stops.push(info); if (!info.visible) lacking.push(info); }
    }
    assert.ok(stops.length >= 10, `only ${stops.length} focus stops`);
    assert.deepEqual(lacking, [], `controls without a visible focus indicator: ${JSON.stringify(lacking)}`);
  });
  await check('N6b-dialog-focus', 'GEN-14/GEN-16: the cancellation dialog takes focus when it opens, keeps Tab inside it, closes on Escape and returns focus to the button that opened it', async () => {
    await travellerA.goto(`${webOrigin}/hotels/bookings/${upcoming}`);
    const trigger = travellerA.getByRole('button', { name: 'Review cancellation' });
    await trigger.focus(); await travellerA.keyboard.press('Enter');
    const dialog = travellerA.getByRole('dialog');
    await ex(dialog).toBeVisible();
    // A native modal dialog makes the page inert; Tab may leave the document for the browser UI (activeElement is then the body) but never reaches page content behind it.
    const inside = () => dialog.evaluate(node => document.activeElement === document.body || node.contains(document.activeElement));
    assert.equal(await inside(), true, 'focus starts inside the dialog');
    for (let step = 0; step < 8; step += 1) { await travellerA.keyboard.press('Tab'); assert.equal(await inside(), true, `Tab ${step + 1} stays inside`); }
    await travellerA.keyboard.press('Shift+Tab'); assert.equal(await inside(), true, 'Shift+Tab stays inside');
    await travellerA.keyboard.press('Escape');
    await ex(dialog).toBeHidden();
    await ex(trigger).toBeFocused();
  });
  await check('N6c-phone-menu-keyboard', 'GEN-14/GEN-16: at phone width the menu opens from the keyboard, moves focus into the menu, closes on Escape and returns focus to the toggle', async () => {
    const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
    await page.goto(`${webOrigin}/hotels`);
    const toggle = page.locator('.aero-menu-toggle');
    await toggle.focus(); await page.keyboard.press('Enter');
    await ex(toggle).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Tab');
    const focusedInMenu = await page.evaluate(() => Boolean(document.activeElement?.closest('nav')));
    assert.equal(focusedInMenu, true, 'the first Tab after opening reaches a link in the menu');
    await page.keyboard.press('Escape');
    await ex(toggle).toHaveAttribute('aria-expanded', 'false');
    await ex(toggle).toBeFocused();
  });

  // N7: screenshots of the moderator workflow and the reservation preview for the manual Aero review (GEN-17).
  for (const width of [1440, 768, 390]) {
    await check(`N7-aero-screens-${width}`, `GEN-17: the moderator workspace and the reservation preview have no horizontal overflow at ${width}px; screenshots saved for the manual Aero review`, async () => {
      const viewport = { width, height: width === 390 ? 844 : 900 };
      const moderator = await signedInPage(nile.moderator.email, 'Moderator12345', '/hotels/manage', viewport);
      await moderator.getByText('Edit property', { exact: true }).click();
      await moderator.getByText(/^Property photography/).click();
      await moderator.getByLabel('Start date').fill('2030-06-20'); await moderator.getByLabel('End date (exclusive)').fill('2030-06-21');
      await moderator.getByRole('button', { name: 'View room calendar' }).click();
      await moderator.locator('li').filter({ has: moderator.getByText('Room 101', { exact: true }) }).getByRole('button', { name: 'Manage room' }).click();
      await ex(editorFor(moderator)).toBeVisible();
      await ex(editorFor(moderator).getByText('Room 101', { exact: true })).toBeVisible();
      await ex(editorFor(moderator)).not.toContainText(nile.rooms['101']);
      const traveller = await signedInPage(travellers.A.email, password, travellers.A.name, viewport);
      await traveller.goto(nileDetail('2030-11-25', '2030-11-27', 1));
      const region = traveller.getByRole('region', { name: 'Choose your room.', exact: true });
      await region.getByRole('button', { name: /^Select room 107/ }).click();
      await region.getByRole('button', { name: 'Preview reservation' }).click();
      await ex(traveller.getByRole('heading', { name: 'Review your reservation' })).toBeVisible();
      for (const [label, page] of [['moderator', moderator], ['preview', traveller]]) {
        const sizes = await page.evaluate(() => ({ viewport: document.documentElement.clientWidth, document: document.documentElement.scrollWidth, body: document.body.scrollWidth }));
        assert.ok(Math.max(sizes.document, sizes.body) <= sizes.viewport + 1, `${label} overflows: ${JSON.stringify(sizes)}`);
        await page.screenshot({ path: join(output, `hotels-${label}-${width}.png`), fullPage: true });
      }
    });
  }

  await check('GEN10-hidden-review-owner', 'GEN-10: hidden review is visible and editable only to its author in the private section, excluded from public list and rating, and deletable', async () => {
    const publicPath = `/hotels/${nile.id}/reviews`;
    const before = must(await call('GET', publicPath), 200, 'public reviews');
    const review = before.items.find(item => item.author.name === travellers.C.name);
    assert.ok(review, 'expected a real review from traveller C');
    const target = `/admin/content/Review/${review.id}`;
    must(await call('PATCH', `${target}/hide`, admin, { confirmed: true, reason: 'GEN-10 isolated QA' }), 200, 'hide review');
    const after = must(await call('GET', publicPath), 200, 'public reviews after hide');
    assert.equal(after.total, before.total - 1);
    const ratingAfterHide = must(await call('GET', `/hotels/${nile.id}`), 200, 'hotel after hide');
    assert.equal(ratingAfterHide.ratingCount, after.total);
    const ownerPage = await signedInPage(travellers.C.email, password, travellers.C.name);
    evidencePages.ownerHidden = ownerPage;
    await ownerPage.goto(`${webOrigin}/hotels/${nile.id}`);
    const hidden = ownerPage.getByRole('region', { name: 'Your hidden reviews' });
    const reviewText = hidden.locator('article.comment > p').filter({ hasText: review.body });
    await ex(reviewText).toHaveCount(1);
    await ex(reviewText).toHaveText(review.body);
    await ex(reviewText).toBeVisible();
    const publicSection = ownerPage.locator('section.panel').filter({ has: ownerPage.getByRole('heading', { name: 'Guest reviews' }) });
    await ex(publicSection.getByText(review.body, { exact: true })).toHaveCount(0);
    await hidden.getByText('Manage your review').click();
    await hidden.getByLabel('Rating').selectOption('2');
    await hidden.getByRole('button', { name: 'Save review' }).click();
    await ex(hidden.getByRole('heading', { name: /^2 / })).toBeVisible();
    for (const viewer of [guest, travellerA, nileModerator]) {
      await viewer.goto(`${webOrigin}/hotels/${nile.id}`);
      await ex(viewer.getByRole('heading', { name: 'Guest reviews' })).toBeVisible();
      await ex(viewer.getByText(review.body, { exact: true })).toHaveCount(0);
    }
    if (!(await hidden.getByRole('checkbox').isVisible())) await hidden.getByText('Manage your review').click();
    await hidden.getByRole('checkbox').check();
    await hidden.getByRole('button', { name: 'Delete review' }).click();
    await ex(hidden).toHaveCount(0);
    assert.equal(must(await call('GET', `/hotels/${nile.id}/reviews/mine-hidden`, travellers.C.cookie), 200, 'hidden reviews after delete').total, 0);
    assert.equal(must(await call('GET', publicPath), 200, 'public reviews after delete').total, after.total);
    const ratingAfterDelete = must(await call('GET', `/hotels/${nile.id}`), 200, 'hotel after delete');
    assert.deepEqual([ratingAfterDelete.ratingCount, ratingAfterDelete.averageRating], [ratingAfterHide.ratingCount, ratingAfterHide.averageRating]);
  });

  const failed = results.filter(result => result.result === 'FAIL').length;
  const passed = results.filter(result => result.result === 'PASS').length;
  const observed = results.filter(result => result.result === 'OBSERVED').length;
  console.log(`DONE ${passed} PASS, ${failed} FAIL, ${observed} OBSERVED`);
  await writeFile(join(output, 'results.json'), JSON.stringify({ database: database.databaseName, results }, null, 2));
  if (failed > 0) process.exitCode = 1;
} catch (error) {
  console.error('WALKTHROUGH ABORTED', error); console.error(logs.join('').slice(-3000)); process.exitCode = 1;
} finally {
  await browser?.close();
  await stop(web); await stop(api);
  await connection?.close();
  await database.server.stop();
  await rm(runtimeDirectory, { recursive: true, force: true });
}
