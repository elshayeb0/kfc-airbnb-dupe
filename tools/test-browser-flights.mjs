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
 * FLT-28 seat choice, FLT-29 manifest/CSV and the FLT-01 airline logo. Only the provider success is synthetic (no Stripe, no money); every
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
    await request(moderatorCtx, 'PUT', '/airlines/' + airline.id + '/baggage-policy', { extraBagUnitPriceUsdMinor: 3000, maxExtraBagCount: 2 }, 200);
    // At 30 days out no tier applies, so cancellation quotes a zero refund and never calls the payment provider.
    await request(moderatorCtx, 'PUT', '/airlines/' + airline.id + '/cancellation-policy', { tiers: [{ daysBefore: 60, refundPercentage: 100 }] }, 200);
    const flightNumber = code + '481';
    const flight = await request(moderatorCtx, 'POST', '/flights', {
      flightNumber, departureAirportCode: 'CAI', arrivalAirportCode: 'LHR',
      departureLocal: { date: day(30), time: '09:00' }, arrivalLocal: { date: day(30), time: '13:30' }
    }, 201);
    await request(moderatorCtx, 'POST', '/flights/' + flight.id + '/cabins', {
      cabinClass: 'Economy', capacity: 10, fareUsdMinor: 20000, freeBagCount: 1, maxBagWeightKg: 23,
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
        await check(dialog).toContainText('Quoted refund USD 0.00');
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
  } finally {
    await Promise.allSettled(contexts.map(ctx => ctx.close()));
  }
  if (failures.length) throw new AggregateError(failures, failures.length + ' Flights acceptance scenario(s) failed');
}
