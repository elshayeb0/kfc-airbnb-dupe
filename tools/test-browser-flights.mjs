import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect } from '@playwright/test';
import sharp from 'sharp';
import { Types } from 'mongoose';
import { getConnectionToken } from '@nestjs/mongoose';
import { createApplication } from '../apps/api/dist/bootstrap.js';
import { readConfig } from '../apps/api/dist/platform/config.js';
import { runDatabaseTransaction } from '../apps/api/dist/database/transaction.js';
import { FLIGHT_PAYMENT_BOOKING_SOURCE } from '../apps/api/dist/modules/flights/settlement-contracts.js';

/**
 * Issue #81 (M2 QA): Flights acceptance in a real browser against the real API, on bookings confirmed by the real
 * Flights operation. FLT-23 e-ticket, FLT-25 history groups, FLT-26 confirmed cancellation with inventory release,
 * FLT-28 seat choice, FLT-29 manifest/CSV, the FLT-01 airline logo, populated search and filters, round-trip reservation and
 * quote, guest return and role/ownership limits, departure eligibility, moderator cabin and flight management, and
 * GEN-14–17 layouts, keyboard, loading, error and retry. Set FLIGHTS_EVIDENCE_DIR to save layout screenshots. Only the provider success is synthetic (no Stripe, no money); every
 * fixture lives in the disposable test database created by tools/test-browser.mjs.
 */
export async function verifyFlights({ browser, connection, database, webOrigin, env, runtimeDirectory }) {
  assert.match(database.databaseName, /^giu_airbnb_test_[a-f0-9]{32}$/);
  assert.equal(connection.name, database.databaseName);
  const config = readConfig(env);
  assert.equal(config.environment, 'test');
  assert.equal(config.database.name, database.databaseName);
  assert.equal(config.stripeSecretKey, null);

  const check = expect.configure({ timeout: 20000 });
  const contexts = [];
  const failures = [];
  const password = 'FlightsFixture12345';
  const suffix = randomUUID().slice(0, 8);
  const day = offset => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
  const email = role => 'flights-' + role + '-' + suffix + '@example.com';
  const button = (scope, name) => scope.getByRole('button', { name, exact: true });
  const url = path => webOrigin + path;
  const apiUrl = path => url('/api' + path);

  async function context() {
    const ctx = await browser.newContext({ reducedMotion: 'reduce', acceptDownloads: true });
    contexts.push(ctx);
    return ctx;
  }
  async function request(ctx, method, path, data, expected) {
    const response = await ctx.request.fetch(apiUrl(path), {
      method,
      headers: { Origin: webOrigin, 'Idempotency-Key': randomUUID() },
      ...(data === undefined ? {} : { data })
    });
    assert.equal(response.status(), expected, method + ' ' + path + ': ' + await response.text());
    return expected === 204 ? null : response.json();
  }
  async function register(ctx, role) {
    const user = await request(ctx, 'POST', '/auth/register', { name: 'Flights ' + role, email: email(role), password, consent: true }, 201);
    await request(ctx, 'POST', '/auth/login', { email: email(role), password }, 200);
    return user;
  }
  async function run(name, action) {
    try {
      await action();
      console.log('PASS: flights ' + name);
    } catch (error) {
      console.error('FAIL: flights ' + name, error);
      failures.push(new Error(name, { cause: error }));
    }
  }
  async function pageFor(ctx, path, action) {
    const page = await ctx.newPage();
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(url(path), { timeout: 120000 });
      await action(page);
    } catch (error) {
      console.error('Browser diagnostics:', await page.locator('body').ariaSnapshot().catch(() => 'snapshot unavailable'));
      throw error;
    } finally {
      await page.close();
    }
  }
  /** The control is marked invalid and described by the expected message. */
  async function assertInline(control, message) {
    await control.locator('xpath=self::*[@aria-invalid="true"]').waitFor();
    const described = await control.evaluate(input => (input.getAttribute('aria-describedby') || '').split(/\s+/)
      .map(id => document.getElementById(id)?.textContent || '').join(' '));
    assert.ok(described.includes(message), 'expected "' + message + '" in "' + described + '"');
  }
  /** Hold through the API, then confirm with a synthetic provider success through the real Flights operation. */
  async function confirmedBooking(ctx, user, flightId, names) {
    const passengers = names.map((fullName, i) => ({ fullName, birthDate: '1990-05-01', documentNumber: 'F' + (7654300 + i), extraBags: 0, bagWeightKg: 0 }));
    const selection = { segments: [{ flightId, cabinClass: 'Economy' }], passengers };
    const preview = await request(ctx, 'POST', '/flight-bookings', selection, 200);
    const hold = await request(ctx, 'POST', '/flight-bookings/hold', { selection, expectedPreviewFingerprint: preview.fingerprint }, 201);
    const id = hold.summary.id;
    const fixtureApp = await createApplication(config);
    try {
      assert.equal(fixtureApp.get(getConnectionToken()).name, database.databaseName);
      const source = fixtureApp.get(FLIGHT_PAYMENT_BOOKING_SOURCE, { strict: false });
      await runDatabaseTransaction(fixtureApp.get(getConnectionToken()), async scope => {
        const facts = await source.readPaymentBookingFacts('Flight', id, scope);
        assert.equal(facts.ownerId, user.id);
        assert.equal((await source.recordPolicyAcceptance({ bookingKind: 'Flight', bookingId: id, actorId: user.id, policyFingerprint: facts.policyFingerprint }, scope)).accepted, true);
        const confirmed = await source.confirmPaidBooking({ bookingKind: 'Flight', bookingId: id, paymentId: new Types.ObjectId().toHexString(), providerSucceededAt: new Date() }, scope);
        assert.equal(confirmed.outcome, 'Confirmed');
      });
    } finally { await fixtureApp.close(); }
    return request(ctx, 'GET', '/flight-bookings/' + id, undefined, 200);
  }
  const seatsOf = bookingId => connection.collection('flightSeatAssignments').find({ bookingId: new Types.ObjectId(bookingId) }).toArray();

  try {
    const admin = await context();
    const moderatorCtx = await context();
    const owner = await context();
    const rival = await context();
    execFileSync(process.execPath, [resolve('apps/api/dist/setup/seed-admin.js')], {
      cwd: runtimeDirectory, env: { ...env, ADMIN_EMAIL: email('admin'), ADMIN_PASSWORD: password }, stdio: 'ignore'
    });
    await request(admin, 'POST', '/auth/login', { email: email('admin'), password }, 200);
    const usedCodes = new Set(await connection.collection('airlines').distinct('code'));
    const code = ['QF', 'QG', 'QH', 'QJ', 'QK'].find(value => !usedCodes.has(value));
    assert.ok(code, 'No unused fixture airline code');
    const airline = await request(admin, 'POST', '/airlines', { name: 'Flights QA airline', code }, 201);
    await register(moderatorCtx, 'moderator');
    // Staff identity fixture only: API authorization stays enabled.
    const assigned = await connection.collection('users').updateOne({ emailNormalized: email('moderator') },
      { $set: { role: 'AirlineModerator', moderatorAssignment: { kind: 'Airline', providerId: new Types.ObjectId(airline.id) }, registrationConsent: null } });
    assert.equal(assigned.modifiedCount, 1);
    await request(moderatorCtx, 'POST', '/auth/login', { email: email('moderator'), password }, 200);
    await request(moderatorCtx, 'PUT', '/airlines/' + airline.id + '/baggage-policy', { extraBagUnitPriceMinor: 3000, maxExtraBagCount: 2 }, 200);
    // At 30 days out no tier applies, so cancellation quotes a zero refund and never calls the payment provider.
    await request(moderatorCtx, 'PUT', '/airlines/' + airline.id + '/cancellation-policy', { tiers: [{ daysBefore: 60, refundPercentage: 100 }] }, 200);
    const flightNumber = code + '481';
    const flight = await request(moderatorCtx, 'POST', '/flights', {
      flightNumber, departureAirportCode: 'CAI', arrivalAirportCode: 'LHR',
      departureLocal: { date: day(30), time: '09:00' }, arrivalLocal: { date: day(30), time: '13:30' }
    }, 201);
    await request(moderatorCtx, 'POST', '/flights/' + flight.id + '/cabins', {
      cabinClass: 'Economy', capacity: 10, fareMinor: 20000, freeBagCount: 1, maxBagWeightKg: 23,
      seatLayout: { firstRow: 1, lastRow: 5, letters: ['A', 'B'] }
    }, 201);
    const ownerUser = await register(owner, 'owner');
    const rivalUser = await register(rival, 'rival');
    const booking = await confirmedBooking(owner, ownerUser, flight.id, ['Amira Seat', 'Karim Seat']);
    const rivalBooking = await confirmedBooking(rival, rivalUser, flight.id, ['Rival Seat']);
    await request(rival, 'PATCH', '/flight-bookings/' + rivalBooking.summary.id + '/seat', { segmentIndex: 0, passengerIndex: 0, seatNumber: '2A' }, 200);
    const id = booking.summary.id;
    assert.equal(booking.summary.status, 'Confirmed');
    assert.ok(booking.summary.reference);

    await run('FLT-28 seat choice on a confirmed booking: invalid and taken seats, retained values, persistence and change', async () => {
      await pageFor(owner, '/flights/bookings/' + id, async page => {
        const form = page.getByRole('form', { name: 'Choose a seat', exact: true });
        const passenger = form.locator('select[name="passenger"]');
        const seat = form.locator('input[name="seat"]');
        const save = async () => (await Promise.all([
          page.waitForResponse(r => r.url() === apiUrl('/flight-bookings/' + id + '/seat') && r.request().method() === 'PATCH'),
          button(form, 'Save seat').click()
        ]))[0];
        await passenger.selectOption({ label: 'Karim Seat' });
        await seat.fill('9Z');
        assert.equal((await save()).status(), 400);
        await assertInline(seat, 'Seat 9Z does not exist in this cabin');
        assert.equal(await seat.inputValue(), '9Z');
        await seat.fill('2A');
        assert.equal((await save()).status(), 409);
        await assertInline(seat, 'This seat is already taken; choose another seat');
        assert.equal(await passenger.inputValue(), '1');
        await seat.fill('1a');
        assert.equal((await save()).status(), 200);
        await check(page.getByText('Karim Seat · ' + flightNumber + ' seat 1A', { exact: true })).toBeVisible();
        await page.reload();
        await check(page.getByText('Karim Seat · ' + flightNumber + ' seat 1A', { exact: true })).toBeVisible();
        await passenger.selectOption({ label: 'Karim Seat' });
        await seat.fill('3B');
        assert.equal((await save()).status(), 200);
        await check(page.getByText('Karim Seat · ' + flightNumber + ' seat 3B', { exact: true })).toBeVisible();
      });
      const stored = await seatsOf(id);
      assert.deepEqual(stored.map(s => s.seatCode), ['3B']);
      assert.deepEqual((await seatsOf(rivalBooking.summary.id)).map(s => s.seatCode), ['2A']);
    });

    await run('FLT-23 / FLT-25 e-ticket download and Upcoming history group', async () => {
      await pageFor(owner, '/flights/bookings/' + id, async page => {
        await check(page.getByRole('status').filter({ hasText: 'Confirmed' })).toBeVisible();
        const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download e-ticket').click()]);
        assert.equal(download.suggestedFilename(), 'e-ticket-' + id + '.pdf');
        assert.equal((await readFile(await download.path())).subarray(0, 5).toString('latin1'), '%PDF-');
      });
      await pageFor(owner, '/flights/bookings', async page => {
        const history = page.getByRole('region', { name: 'Flight booking history', exact: true });
        await history.getByRole('combobox').selectOption('Upcoming');
        await check(history.getByText('Reference ' + booking.summary.reference, { exact: true })).toBeVisible();
        await history.getByRole('combobox').selectOption('Cancelled');
        await check(history.getByRole('heading', { name: 'No flight bookings', exact: true })).toBeVisible();
      });
    });

    await run('FLT-29 moderator manifest lists the booking and exports the passenger CSV', async () => {
      await pageFor(moderatorCtx, '/flights/manage', async page => {
        await page.getByLabel('Open existing flight by ID').fill(flight.id);
        await button(page, 'Open flight').click();
        const manifest = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Passenger manifest', exact: true }) });
        await check(manifest.getByText('Reference ' + booking.summary.reference, { exact: true })).toBeVisible();
        const [download] = await Promise.all([page.waitForEvent('download'), button(manifest, 'Export passenger CSV').click()]);
        assert.equal(download.suggestedFilename(), 'passengers-' + flight.id + '.csv');
        const lines = (await readFile(await download.path(), 'utf8')).trim().split(/\r\n/);
        assert.equal(lines[0], '"Reference","Status","Cabin","Passenger","Type","Seat","Extra bags"');
        for (const name of ['Amira Seat', 'Karim Seat', 'Rival Seat']) assert.ok(lines.some(line => line.includes(',"' + name + '",')), name + ' missing from CSV');
        // Passport/document numbers are never exported.
        assert.ok(lines.every(line => !/F76543\d\d/.test(line)));
      });
    });

    await run('FLT-01 moderator uploads one airline logo, shown on the profile and to travellers, and removes it with confirmation', async () => {
      const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#2a6f97' } }).png().toBuffer();
      const logo = { name: 'logo.png', mimeType: 'image/png', buffer: png };
      const images = apiUrl('/airlines/' + airline.id + '/images');
      await pageFor(moderatorCtx, '/flights/manage', async page => {
        // Saving reloads the airline and the editor returns collapsed, so reopen it before each action.
        const editor = page.locator('summary').filter({ hasText: 'Edit profile and policies' });
        const openEditor = async () => { if (!(await editor.evaluate(node => node.parentElement.open))) await editor.click(); };
        const upload = async () => (await openEditor(), await Promise.all([
          page.waitForResponse(r => r.url() === images && r.request().method() === 'POST'),
          (await page.locator('input[name="file"]').setInputFiles(logo), button(page, 'Upload logo').click())
        ]))[0];
        assert.equal((await upload()).status(), 201);
        await check(page.getByRole('img', { name: 'Flights QA airline logo', exact: true })).toBeVisible();
        assert.match((await request(owner, 'GET', '/airlines/' + airline.id, undefined, 200)).logo.url, /^\/api\/media\/Airline\//);
        // One logo per airline: a second upload is refused and the first stays.
        assert.equal((await upload()).status(), 409);
        await check(page.getByText('An airline can have only one logo')).toBeVisible();
        await openEditor();
        await button(page, 'Remove logo').click();
        const [removed] = await Promise.all([
          page.waitForResponse(r => r.url().startsWith(images + '/') && r.request().method() === 'DELETE'),
          button(page, 'Confirm remove logo').click()
        ]);
        assert.ok([200, 204].includes(removed.status()), 'remove logo: ' + removed.status());
        await check(page.getByRole('img', { name: 'Flights QA airline logo', exact: true })).toHaveCount(0);
      });
      assert.equal((await request(owner, 'GET', '/airlines/' + airline.id, undefined, 200)).logo, null);
    });

    await run('FLT-26 confirmed cancellation quotes the refund, releases seats once and moves to Cancelled', async () => {
      const before = (await request(owner, 'GET', '/flights/' + flight.id, undefined, 200)).cabins[0].availableSeats;
      await pageFor(owner, '/flights/bookings/' + id, async page => {
        await button(page, 'Review cancellation').click();
        const dialog = page.getByRole('dialog');
        await check(dialog.getByText('Cancel the entire booking?', { exact: true })).toBeVisible();
        await check(dialog).toContainText('Quoted refund EGP 0.00');
        const [cancelled] = await Promise.all([
          page.waitForResponse(r => r.url() === apiUrl('/flight-bookings/' + id + '/cancel') && r.request().method() === 'POST'),
          button(dialog, 'Confirm cancellation').click()
        ]);
        assert.equal(cancelled.status(), 200, await cancelled.text());
        await check(page.getByRole('status').filter({ hasText: 'Cancelled' })).toBeVisible();
        await check(page.getByText(/^Cancelled by user/)).toBeVisible();
        await check(button(page, 'Review cancellation')).toHaveCount(0);
        await check(page.getByRole('form', { name: 'Choose a seat', exact: true })).toHaveCount(0);
      });
      const after = (await request(owner, 'GET', '/flights/' + flight.id, undefined, 200)).cabins[0].availableSeats;
      assert.equal(after, before + 2);
      assert.deepEqual(await seatsOf(id), []);
      // A repeated owner cancel replays the cancelled booking and never releases seats twice.
      assert.equal((await request(owner, 'POST', '/flight-bookings/' + id + '/cancel', { confirmed: true, quoteFingerprint: 'repeat' }, 200)).summary.status, 'Cancelled');
      assert.equal((await request(owner, 'GET', '/flights/' + flight.id, undefined, 200)).cabins[0].availableSeats, after);
      await pageFor(owner, '/flights/bookings', async page => {
        const history = page.getByRole('region', { name: 'Flight booking history', exact: true });
        await history.getByRole('combobox').selectOption('Cancelled');
        await check(history.getByText('Reference ' + booking.summary.reference, { exact: true })).toBeVisible();
      });
    });
    // ---- Remaining #81 scope: search, reservation, access, departure, moderator management and layouts ----
    const searchDate = day(50);
    const returnDate = day(55);
    const pad = n => String(n).padStart(2, '0');
    async function schedule(ctx, number, from, to, departureLocal, arrivalLocal, cabins) {
      const created = await request(ctx, 'POST', '/flights', { flightNumber: number, departureAirportCode: from, arrivalAirportCode: to, departureLocal, arrivalLocal }, 201);
      for (const cabin of cabins) await request(ctx, 'POST', '/flights/' + created.id + '/cabins', cabin, 201);
      return created;
    }
    const economy = fareMinor => ({ cabinClass: 'Economy', capacity: 9, fareMinor, freeBagCount: 1, maxBagWeightKg: 23 });
    // Eleven DXB → HND flights on one departure-local date: fares EGP 100…1100, durations 8h30m…8h00m (shortest is the dearest).
    const searchFlights = [];
    for (let i = 0; i <= 10; i++) {
      const cabins = [economy((i + 1) * 10000), ...(i === 0 ? [{ cabinClass: 'Business', capacity: 4, fareMinor: 500000, freeBagCount: 2, maxBagWeightKg: 32 }] : [])];
      searchFlights.push(await schedule(moderatorCtx, code + String(600 + i), 'DXB', 'HND',
        { date: searchDate, time: pad(i) + ':15' }, { date: searchDate, time: pad(i + 13) + ':' + pad(15 + (10 - i) * 3) }, cabins));
    }
    const returnFlight = await schedule(moderatorCtx, code + '650', 'HND', 'DXB', { date: returnDate, time: '10:00' }, { date: returnDate, time: '15:00' }, [economy(25000)]);
    const searchPath = '/flights?' + new URLSearchParams({ departureAirportCode: 'DXB', arrivalAirportCode: 'HND', departureDate: searchDate, passengerCount: '1' });
    const fareOf = async article => Number((/EGP\s([\d,]+\.\d\d)/.exec(await article.locator('label').first().innerText()) || [])[1]?.replace(/,/g, ''));
    const evidenceDirectory = env.FLIGHTS_EVIDENCE_DIR || process.env.FLIGHTS_EVIDENCE_DIR || '';

    await run('FLT-11 / FLT-15 / FLT-17 / GEN-05 / GEN-06 populated search: 10/11 pages, local times, combined filters, sorting, cabin and no-match', async () => {
      await pageFor(owner, searchPath, async page => {
        const results = page.getByRole('region', { name: 'Flight search results', exact: true });
        const articles = results.locator('article');
        const matching = results.locator('#outbound-flights + .result-count[role="status"]');
        await check(matching).toHaveText('11 matching flights');
        await check(articles).toHaveCount(10);
        // Departure-local airport times with their offsets (Dubai +04:00, Tokyo +09:00).
        const first = articles.first();
        await check(first).toContainText(code + '600');
        assert.equal(await first.locator('time').first().innerText(), '00:15');
        assert.equal(await first.locator('time').first().getAttribute('datetime'), searchDate + 'T00:15+04:00');
        assert.equal(await first.locator('time').nth(1).getAttribute('datetime'), searchDate + 'T13:45+09:00');
        const pager = page.getByRole('navigation', { name: 'Result pages', exact: true });
        await check(pager).toContainText('Page 1');
        await button(pager, 'Next').click();
        await check(pager).toContainText('Page 2');
        await check(articles).toHaveCount(1);
        await check(articles.first()).toContainText(code + '610');
        await check(button(pager, 'Next')).toBeDisabled();
        await button(pager, 'Previous').click();
        await check(articles).toHaveCount(10);

        const minPrice = page.locator('input[name="minPrice"]');
        const maxPrice = page.locator('input[name="maxPrice"]');
        await page.locator('summary').filter({ hasText: 'Sort by' }).click();
        const sort = page.locator('select[name="sort"]');
        const cabin = page.locator('select[name="cabinClass"]');
        const apply = async () => (await Promise.all([
          page.waitForResponse(r => r.url().startsWith(apiUrl('/flights/search?')) && r.request().method() === 'GET'),
          button(page, 'Apply filters').click()
        ]))[0];
        // Combined fare range and price sort.
        await minPrice.fill('300'); await maxPrice.fill('800'); await sort.selectOption('PriceDesc');
        const ranged = await apply();
        const query = new URL(ranged.url()).searchParams;
        assert.deepEqual([query.get('minPriceMinor'), query.get('maxPriceMinor'), query.get('sort')], ['30000', '80000', 'PriceDesc']);
        await check(matching).toHaveText('6 matching flights');
        const fares = [];
        for (let i = 0; i < 6; i++) fares.push(await fareOf(articles.nth(i)));
        assert.deepEqual(fares, [800, 700, 600, 500, 400, 300]);
        // Duration sort keeps the fare range: the shortest flight in range comes first.
        await sort.selectOption('DurationAsc');
        await apply();
        await check(articles.first()).toContainText(code + '607');
        // An impossible range is refused in place, the values are kept and nothing is requested.
        let searched = 0;
        const counter = r => { if (r.url().startsWith(apiUrl('/flights/search?'))) searched++; };
        page.on('request', counter);
        await minPrice.fill('900'); await maxPrice.fill('200');
        await button(page, 'Apply filters').click();
        await assertInline(maxPrice, 'Minimum fare must be less than or equal to maximum fare.');
        assert.deepEqual([await minPrice.inputValue(), await maxPrice.inputValue()], ['900', '200']);
        page.off('request', counter);
        assert.equal(searched, 0);
        // No match, then a cabin filter.
        await minPrice.fill('6000'); await maxPrice.fill('');
        await apply();
        await check(matching).toHaveText('0 matching flights');
        await check(results.getByRole('heading', { name: 'No matching flights', exact: true })).toBeVisible();
        await minPrice.fill(''); await cabin.selectOption('Business'); await sort.selectOption('DepartureAsc');
        await apply();
        await check(matching).toHaveText('1 matching flight');
        await check(articles.first()).toContainText(code + '600');
        await check(articles.first()).toContainText('EGP 5,000.00');
        await button(page, 'Clear filters').click();
        await check(matching).toHaveText('11 matching flights');
      });
    });

    await run('FLT-12 / FLT-19 / FLT-21 round-trip reservation: cabins, adult/child/infant fares, baggage validation, retained values, exact EGP total and hold', async () => {
      const outbound = searchFlights[2];
      const minusYears = (date, years) => String(Number(date.slice(0, 4)) - years) + date.slice(4);
      const roundTripPath = '/flights?' + new URLSearchParams({ departureAirportCode: 'DXB', arrivalAirportCode: 'HND', departureDate: searchDate, returnDate, passengerCount: '3' });
      let holdId = '';
      await pageFor(owner, roundTripPath, async page => {
        const results = page.getByRole('region', { name: 'Flight search results', exact: true });
        const outSection = results.locator('section').filter({ has: page.getByRole('heading', { name: 'Outbound flights', exact: true }) });
        const backSection = results.locator('section').filter({ has: page.getByRole('heading', { name: 'Return flights', exact: true }) });
        await check(backSection.getByRole('status')).toHaveText('1 matching flight');
        await outSection.locator('article').filter({ hasText: code + '602' }).locator('label').filter({ hasText: 'Economy' }).click();
        await backSection.locator('article').filter({ hasText: code + '650' }).locator('label').filter({ hasText: 'Economy' }).click();
        const proceed = page.getByRole('link', { name: 'Continue to passenger details' }).first();
        const target = new URL(await proceed.getAttribute('href'), webOrigin);
        assert.deepEqual(Object.fromEntries(target.searchParams), { count: '3', out: outbound.id, cabin: 'Economy', back: returnFlight.id, returnCabin: 'Economy' });
        await page.goto(target.href);
        await check(page.getByRole('heading', { name: 'Traveller 1 of 3', exact: true })).toBeVisible();
        const field = name => page.locator('input[name="' + name + '"]');
        const traveller = async (name, birth, document) => { await field('name').fill(name); await field('birth').fill(birth); await field('document').fill(document); };
        await traveller('Amal Adult', '1988-03-04', 'A-100');
        await button(page, 'Add an extra bag').click();
        await field('weight').fill('30');
        await page.getByRole('button', { name: /^Next passenger/ }).click();
        await traveller('Sami Child', minusYears(searchDate, 6), 'C-200');
        await page.getByRole('button', { name: /^Next passenger/ }).click();
        await traveller('Nour Infant', minusYears(searchDate, 1), 'I-300');
        const [rejected] = await Promise.all([
          page.waitForResponse(r => r.url() === apiUrl('/flight-bookings') && r.request().method() === 'POST'),
          page.getByRole('button', { name: /^Review booking/ }).click()
        ]);
        assert.equal(rejected.status(), 400);
        // The failing traveller is reopened with the error on the weight and every value kept.
        await check(page.getByRole('heading', { name: 'Traveller 1 of 3', exact: true })).toBeVisible();
        await assertInline(field('weight'), 'at most 23 kg');
        assert.deepEqual([await field('name').inputValue(), await field('document').inputValue(), await field('weight').inputValue()], ['Amal Adult', 'A-100', '30']);
        await field('weight').fill('20');
        await page.getByRole('button', { name: /^Next passenger/ }).click();
        assert.equal(await field('document').inputValue(), 'C-200');
        await page.getByRole('button', { name: /^Next passenger/ }).click();
        assert.equal(await field('document').inputValue(), 'I-300');
        const [quoted] = await Promise.all([
          page.waitForResponse(r => r.url() === apiUrl('/flight-bookings') && r.request().method() === 'POST'),
          page.getByRole('button', { name: /^Review booking/ }).click()
        ]);
        assert.equal(quoted.status(), 200);
        const preview = await quoted.json();
        // Adults and children pay the cabin fare, infants 10%; one extra bag at EGP 30 on each leg.
        assert.equal(preview.totalMinor, (30000 + 3000 + 30000 + 3000) + (25000 + 3000 + 25000 + 2500));
        const quotation = page.getByRole('region', { name: 'Booking quotation', exact: true });
        await check(quotation).toContainText('Amal Adult · Adult');
        await check(quotation).toContainText('Sami Child · Child');
        await check(quotation).toContainText('Nour Infant · Infant');
        await check(quotation).toContainText('EGP 30.00 fare + EGP 0.00 baggage');
        await check(quotation).toContainText('EGP 300.00 fare + EGP 30.00 baggage (1 extra bags, 20 kg each)');
        await check(quotation).toContainText('EGP 660.00');
        await check(quotation).toContainText('EGP 555.00');
        await check(page.getByRole('complementary', { name: 'Journey summary', exact: true })).toContainText('Booking total');
        await check(page.getByRole('complementary', { name: 'Journey summary', exact: true })).toContainText('EGP 1,215.00');
        const [held] = await Promise.all([
          page.waitForResponse(r => r.url() === apiUrl('/flight-bookings/hold') && r.request().method() === 'POST'),
          page.getByRole('button', { name: /^Hold seats and continue/ }).click()
        ]);
        assert.equal(held.status(), 201);
        holdId = (await held.json()).summary.id;
        await page.waitForURL(url('/checkout/Flight/' + holdId));
      });
      const hold = await request(owner, 'GET', '/flight-bookings/' + holdId, undefined, 200);
      assert.equal(hold.summary.status, 'PendingPayment');
      assert.equal(hold.summary.totalMinor, 121500);
      assert.deepEqual(hold.segments.map(s => s.charges.map(c => [c.category, c.seatCount])), [[['Adult', 1], ['Child', 1], ['Infant', 0]], [['Adult', 1], ['Child', 1], ['Infant', 0]]]);
    });

    await run('ACC-10 / ACC-11 guest sign-in returns to the flight reservation; roles and ownership are enforced in the UI', async () => {
      const bookPath = '/flights/book?' + new URLSearchParams({ out: returnFlight.id, cabin: 'Economy', count: '1' });
      const guest = await context();
      await pageFor(guest, bookPath, async page => {
        const signIn = page.locator('main').getByRole('link', { name: 'Sign in', exact: true });
        await check(page.getByText('Sign in to continue.')).toBeVisible();
        const destination = new URL(await signIn.getAttribute('href'), webOrigin);
        assert.equal(destination.pathname, '/account');
        assert.equal(destination.searchParams.get('returnTo'), bookPath);
        await signIn.click();
        await page.locator('#login-email').fill(email('rival'));
        await page.locator('#login-password').fill(password);
        await button(page, 'Sign in').click();
        await page.waitForURL(url(bookPath));
        await check(page.getByRole('heading', { name: 'Traveller 1 of 1', exact: true })).toBeVisible();
      });
      await pageFor(moderatorCtx, bookPath, async page => {
        await check(page.getByText('This action is unavailable for your account.')).toBeVisible();
        await check(page.locator('input[name="name"]')).toHaveCount(0);
      });
      await pageFor(owner, '/flights/manage', async page => {
        await check(page.getByText('This action is unavailable for your account.')).toBeVisible();
        await check(page.getByText('Schedule a new flight')).toHaveCount(0);
      });
      await pageFor(rival, '/flights/bookings/' + id, async page => {
        await check(page.locator('main').getByRole('alert')).toBeVisible();
        await check(page.getByText(booking.summary.reference)).toHaveCount(0);
        await check(page.getByText('Amira Seat')).toHaveCount(0);
      });
    });

    await run('FLT-30 / GEN-11 departure closes cancellation and seat choice; arrival completes the booking into Past (simulated clock)', async () => {
      const flown = await schedule(moderatorCtx, code + '660', 'CAI', 'LHR', { date: day(40), time: '09:00' }, { date: day(40), time: '13:30' },
        [{ ...economy(20000), capacity: 4, seatLayout: { firstRow: 1, lastRow: 2, letters: ['A', 'B'] } }]);
      const trip = await confirmedBooking(owner, ownerUser, flown.id, ['Flown Traveller']);
      const tripId = trip.summary.id;
      const flights = connection.collection('flights');
      // Simulated passage of time in the disposable database only: departed one hour ago, still in the air.
      const departed = await flights.updateOne({ _id: new Types.ObjectId(flown.id) }, { $set: { departureAt: new Date(Date.now() - 3600000), arrivalAt: new Date(Date.now() + 3 * 3600000) } });
      assert.equal(departed.modifiedCount, 1);
      await pageFor(owner, '/flights/bookings/' + tripId, async page => {
        const [quote] = await Promise.all([
          page.waitForResponse(r => r.url() === apiUrl('/flight-bookings/' + tripId + '/cancellation-quote')),
          button(page, 'Review cancellation').click()
        ]);
        assert.equal(quote.status(), 409);
        await check(page.getByRole('alert').filter({ hasText: 'cannot be cancelled once the outbound flight has departed' }).first()).toBeVisible();
        await check(page.getByRole('dialog')).toHaveCount(0);
        const form = page.getByRole('form', { name: 'Choose a seat', exact: true });
        await form.locator('input[name="seat"]').fill('2B');
        const [seat] = await Promise.all([
          page.waitForResponse(r => r.url() === apiUrl('/flight-bookings/' + tripId + '/seat') && r.request().method() === 'PATCH'),
          button(form, 'Save seat').click()
        ]);
        assert.equal(seat.status(), 409);
        await check(form.getByRole('alert')).toContainText('Seat choice closes one hour before departure');
      });
      assert.deepEqual(await seatsOf(tripId), []);
      assert.equal((await request(owner, 'GET', '/flight-bookings/' + tripId, undefined, 200)).summary.status, 'Confirmed');
      const arrived = await flights.updateOne({ _id: new Types.ObjectId(flown.id) }, { $set: { departureAt: new Date(Date.now() - 6 * 3600000), arrivalAt: new Date(Date.now() - 60000) } });
      assert.equal(arrived.modifiedCount, 1);
      await pageFor(owner, '/flights/bookings', async page => {
        const history = page.getByRole('region', { name: 'Flight booking history', exact: true });
        await history.getByRole('combobox').selectOption('Past');
        await check(history.getByText('Reference ' + trip.summary.reference, { exact: true })).toBeVisible();
        await history.getByRole('combobox').selectOption('Upcoming');
        await check(history.getByText('Reference ' + trip.summary.reference, { exact: true })).toHaveCount(0);
      });
      await pageFor(owner, '/flights/bookings/' + tripId, async page => {
        await check(page.getByRole('status').filter({ hasText: 'Completed' })).toBeVisible();
        await check(button(page, 'Review cancellation')).toHaveCount(0);
        await check(page.getByRole('form', { name: 'Choose a seat', exact: true })).toHaveCount(0);
      });
    });

    await run('FLT-04 / FLT-06 moderator adds and edits a cabin, then cancels the flight; the pending hold is invalidated and its seats released', async () => {
      const managed = await schedule(moderatorCtx, code + '670', 'DXB', 'CDG', { date: day(60), time: '08:00' }, { date: day(60), time: '12:30' }, []);
      await pageFor(moderatorCtx, '/flights/manage', async page => {
        await page.getByLabel('Open existing flight by ID').fill(managed.id);
        await button(page, 'Open flight').click();
        await check(page.getByRole('heading', { name: code + '670', exact: true })).toBeVisible();
        await page.locator('summary').filter({ hasText: 'Add cabin category' }).click();
        const addForm = page.locator('form').filter({ has: button(page, 'Add cabin') });
        await addForm.locator('select[name="class"]').selectOption('Economy');
        await addForm.locator('input[name="capacity"]').fill('5');
        await addForm.locator('input[name="fare"]').fill('99.5');
        await addForm.locator('input[name="free"]').fill('1');
        await addForm.locator('input[name="weight"]').fill('23');
        await button(addForm, 'Add cabin').click();
        await check(page.getByRole('status').filter({ hasText: 'Saved ' + code + '670.' })).toBeVisible();
        await check(page.locator('dd').filter({ hasText: '99.50' })).toContainText('5 seats remaining');
        await page.locator('summary').filter({ hasText: 'Edit Economy' }).click();
        const editForm = page.locator('form').filter({ has: button(page, 'Save cabin') });
        await editForm.locator('input[name="fare"]').fill('120');
        await button(editForm, 'Save cabin').click();
        await check(page.locator('dd').filter({ hasText: '120.00' })).toContainText('5 seats remaining');
      });
      const selection = { segments: [{ flightId: managed.id, cabinClass: 'Economy' }], passengers: [{ fullName: 'Pending Traveller', birthDate: '1990-05-01', documentNumber: 'P-670', extraBags: 0, bagWeightKg: 0 }] };
      const preview = await request(owner, 'POST', '/flight-bookings', selection, 200);
      assert.equal(preview.totalMinor, 12000);
      const pending = await request(owner, 'POST', '/flight-bookings/hold', { selection, expectedPreviewFingerprint: preview.fingerprint }, 201);
      await pageFor(moderatorCtx, '/flights/manage', async page => {
        await page.getByLabel('Open existing flight by ID').fill(managed.id);
        await button(page, 'Open flight').click();
        await button(page, 'Cancel flight').click();
        await check(page.getByText('Cancel this flight and release its seats?', { exact: false })).toBeVisible();
        const [cancelled] = await Promise.all([
          page.waitForResponse(r => r.url() === apiUrl('/flights/' + managed.id + '/cancel') && r.request().method() === 'POST'),
          button(page, 'Confirm flight cancellation').click()
        ]);
        assert.equal(cancelled.status(), 200);
        assert.equal((await cancelled.json()).status, 'Cancelled');
        await check(button(page, 'Cancel flight')).toHaveCount(0);
      });
      const invalidated = await request(owner, 'GET', '/flight-bookings/' + pending.summary.id, undefined, 200);
      assert.equal(invalidated.summary.invalidationReason, 'FlightCancelled');
      const stored = await connection.collection('flights').findOne({ _id: new Types.ObjectId(managed.id) });
      assert.equal(stored.status, 'Cancelled');
      assert.equal(stored.cabins[0].heldSeats, 0);
    });

    await run('GEN-14 / GEN-15 / GEN-16 / GEN-17 Flights pages at 1440/768/390 px, keyboard airport choice with visible focus, loading, error and retry', async () => {
      const pages = [['search', searchPath], ['detail', '/flights/' + searchFlights[0].id], ['history', '/flights/bookings'], ['booking', '/flights/bookings/' + id]];
      for (const [width, height] of [[1440, 900], [768, 1024], [390, 844]]) {
        for (const [name, path] of pages) {
          const page = await owner.newPage();
          try {
            await page.setViewportSize({ width, height });
            await page.goto(url(path), { timeout: 120000 });
            await check(page.getByRole('heading', { level: 1 })).toBeVisible();
            await page.waitForLoadState('networkidle');
            const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
            assert.ok(overflow <= 1, name + ' at ' + width + 'px scrolls horizontally by ' + overflow + 'px');
            if (evidenceDirectory) await page.screenshot({ path: resolve(evidenceDirectory, name + '-' + width + '.png'), fullPage: false });
          } finally { await page.close(); }
        }
      }
      for (const [width, height] of [[1440, 900], [390, 844]]) {
        const page = await moderatorCtx.newPage();
        try {
          await page.setViewportSize({ width, height });
          await page.goto(url('/flights/manage'), { timeout: 120000 });
          await check(page.getByRole('heading', { name: 'Airline management', exact: true })).toBeVisible();
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          assert.ok(overflow <= 1, 'manage at ' + width + 'px scrolls horizontally by ' + overflow + 'px');
          if (evidenceDirectory) await page.screenshot({ path: resolve(evidenceDirectory, 'manage-' + width + '.png'), fullPage: false });
        } finally { await page.close(); }
      }
      await pageFor(owner, '/flights', async page => {
        // Keyboard only: choose airports from the directory, move with Tab and see the focus ring.
        const from = page.getByRole('combobox', { name: 'From airport' });
        await from.focus();
        await page.keyboard.type('dub');
        // Wait for the airport directory's suggestion, as a keyboard user would.
        await check(page.getByRole('listbox', { name: 'From airport suggestions' }).getByRole('option').filter({ hasText: 'DXB' })).toBeVisible();
        await page.keyboard.press('ArrowDown');
        await check(from).toHaveAttribute('aria-activedescendant', /-option-0$/);
        await page.keyboard.press('Enter');
        assert.equal(await from.inputValue(), 'DXB');
        await page.keyboard.press('Tab');
        await page.keyboard.type('HND');
        await page.keyboard.press('Escape');
        await page.keyboard.press('Tab');
        const focused = await page.evaluate(() => {
          const element = document.activeElement;
          const style = getComputedStyle(element);
          return { label: element.getAttribute('aria-label'), visible: element.matches(':focus-visible'), ring: style.outlineStyle !== 'none' || style.boxShadow !== 'none' };
        });
        assert.deepEqual(focused, { label: 'Swap departure and arrival airports', visible: true, ring: true });
        await page.keyboard.press('Enter');
        assert.equal(await from.inputValue(), 'HND');
        await page.keyboard.press('Enter');
        assert.equal(await from.inputValue(), 'DXB');
        await page.locator('input[name="departureDate"]').fill(searchDate);
        // The first search is slow and then fails; the page shows loading, then the error, then succeeds on retry.
        let attempts = 0;
        await page.route(u => u.pathname === '/api/flights/search', async route => {
          attempts++;
          if (attempts > 1) return route.continue();
          await new Promise(done => setTimeout(done, 1500));
          await route.fulfill({ status: 503, json: { statusCode: 503, code: 'SERVICE_UNAVAILABLE', message: 'Flight search is temporarily unavailable', requestId: 'browser-fixture' } });
        });
        await button(page, 'Search flights').click();
        const results = page.getByRole('region', { name: 'Flight search results', exact: true });
        await check(results.getByRole('status').filter({ hasText: 'Loading…' })).toBeVisible();
        await check(results.getByRole('alert')).toContainText('Flight search is temporarily unavailable');
        await button(page, 'Search flights').click();
        await check(results.getByRole('status').filter({ hasText: 'matching' }).first()).toHaveText('11 matching flights');
        await check(results.getByRole('alert')).toHaveCount(0);
        assert.equal(attempts, 2);
      });
    });
  } finally {
    await Promise.allSettled(contexts.map(ctx => ctx.close()));
  }
  if (failures.length) throw new AggregateError(failures, failures.length + ' Flights acceptance scenario(s) failed');
}
