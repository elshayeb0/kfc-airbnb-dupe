import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { expect } from '@playwright/test';
import { Types } from 'mongoose';
import { getConnectionToken } from '@nestjs/mongoose';
import { createApplication } from '../apps/api/dist/bootstrap.js';
import { readConfig } from '../apps/api/dist/platform/config.js';
import { runDatabaseTransaction } from '../apps/api/dist/database/transaction.js';
import { FLIGHT_PAYMENT_BOOKING_SOURCE } from '../apps/api/dist/modules/flights/settlement-contracts.js';

/** Step 23H regression: independent fixtures, no external provider traffic. */
export async function verifyReleaseRemediation({ browser, connection, database, webOrigin, env, runtimeDirectory }) {
  assert.match(database.databaseName, /^giu_airbnb_test_[a-f0-9]{32}$/);
  assert.equal(connection.name, database.databaseName);
  const config = readConfig(env);
  assert.equal(config.environment, 'test');
  assert.equal(config.database.name, database.databaseName);
  assert.equal(config.database.uri, database.uri);
  assert.equal(config.stripeSecretKey, null);

  const check = expect.configure({ timeout: 15000 });
  const contexts = [];
  const failures = [];
  const password = 'ReleaseFixture12345';
  const suffix = randomUUID().slice(0, 8);
  const day = offset => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
  const email = role => 'release-' + role + '-' + suffix + '@example.com';
  const button = (scope, name) => scope.getByRole('button', { name, exact: true });
  const heading = (scope, name) => scope.getByRole('heading', { name, exact: true });
  const url = path => webOrigin + path;
  const apiUrl = path => url('/api' + path);
  async function context() {
    const ctx = await browser.newContext({ reducedMotion: 'reduce' });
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
    return request(ctx, 'POST', '/auth/register', {
      name: 'Release fixture ' + role, email: email(role), password, consent: true
    }, 201);
  }
  async function login(ctx, role) {
    await request(ctx, 'POST', '/auth/login', { email: email(role), password }, 200);
  }
  async function moderator(ctx, kind, providerId, role) {
    await register(ctx, role);
    // Staff identity fixture only: actual API authorization remains enabled.
    const assigned = await connection.collection('users').updateOne(
      { emailNormalized: email(role) },
      { $set: {
        role: kind + 'Moderator',
        moderatorAssignment: { kind, providerId: new Types.ObjectId(providerId) },
        registrationConsent: null
      } }
    );
    assert.equal(assigned.modifiedCount, 1);
    await login(ctx, role);
  }
  async function run(name, action) {
    try {
      await action();
      console.log('PASS: release remediation ' + name);
    } catch (error) {
      console.error('FAIL: release remediation ' + name, error);
      failures.push(new Error(name, { cause: error }));
    }
  }
  async function pageFor(ctx, path, action, viewport = { width: 1440, height: 900 }) {
    const page = await ctx.newPage();
    try {
      await page.setViewportSize(viewport);
      await page.goto(url(path), { timeout: 120000 });
      await action(page);
    } catch (error) {
      console.error('Browser diagnostics:', await page.locator('body').ariaSnapshot().catch(() => 'snapshot unavailable'));
      throw error;
    } finally {
      await page.close();
    }
  }

  try {
    const admin = await context();
    const traveller = await context();
    const airlineModerator = await context();
    const hotelModerator = await context();
    execFileSync(process.execPath, [resolve('apps/api/dist/setup/seed-admin.js')], {
      cwd: runtimeDirectory,
      env: { ...env, ADMIN_EMAIL: email('admin'), ADMIN_PASSWORD: password },
      stdio: 'ignore'
    });
    await login(admin, 'admin');
    const user = await register(traveller, 'traveller');
    await login(traveller, 'traveller');

    await run('FLT-28 / GEN-05 eleven assigned seats', async () => {
      // Select an unused airline code, avoiding earlier browser suite fixtures.
      const usedCodes = new Set(await connection.collection('airlines').distinct('code'));
      const code = ['ZR', 'ZQ', 'ZX', 'ZV'].find(value => !usedCodes.has(value));
      assert.ok(code, 'No unused fixture airline code');
      const airline = await request(admin, 'POST', '/airlines', { name: 'Release fixture airline', code }, 201);
      await moderator(airlineModerator, 'Airline', airline.id, 'airline');
      await request(airlineModerator, 'PUT', '/airlines/' + airline.id + '/baggage-policy',
        { extraBagUnitPriceUsdMinor: 3000, maxExtraBagCount: 2 }, 200);
      await request(airlineModerator, 'PUT', '/airlines/' + airline.id + '/cancellation-policy',
        { tiers: [{ daysBefore: 7, refundPercentage: 100 }] }, 200);
      const flightNumber = code + '801';
      const flight = await request(airlineModerator, 'POST', '/flights', {
        flightNumber, departureAirportCode: 'CAI', arrivalAirportCode: 'LHR',
        departureLocal: { date: day(30), time: '10:00' },
        arrivalLocal: { date: day(30), time: '14:30' }
      }, 201);
      await request(airlineModerator, 'POST', '/flights/' + flight.id + '/cabins', {
        cabinClass: 'Economy', capacity: 30, fareUsdMinor: 20000, freeBagCount: 1,
        maxBagWeightKg: 23, seatLayout: { firstRow: 1, lastRow: 15, letters: ['A', 'B'] }
      }, 201);
      const passengers = Array.from({ length: 11 }, (_, i) => ({
        fullName: 'Release Passenger ' + String(i + 1).padStart(2, '0'),
        birthDate: '1990-05-01', documentNumber: 'P' + (1234500 + i),
        extraBags: 0, bagWeightKg: 0
      }));
      const selection = { segments: [{ flightId: flight.id, cabinClass: 'Economy' }], passengers };
      const preview = await request(traveller, 'POST', '/flight-bookings', selection, 200);
      assert.equal(preview.totalUsdMinor, 220000);
      const hold = await request(traveller, 'POST', '/flight-bookings/hold',
        { selection, expectedPreviewFingerprint: preview.fingerprint }, 201);
      const id = hold.summary.id;
      assert.equal(hold.summary.status, 'PendingPayment');
      const fixtureApp = await createApplication(config);
      try {
        const fixtureConnection = fixtureApp.get(getConnectionToken());
        assert.equal(fixtureConnection.name, database.databaseName);
        const source = fixtureApp.get(FLIGHT_PAYMENT_BOOKING_SOURCE, { strict: false });
        // Synthetic provider success only; real booking-domain confirmation.
        await runDatabaseTransaction(fixtureConnection, async scope => {
          const facts = await source.readPaymentBookingFacts('Flight', id, scope);
          assert.equal(facts.ownerId, user.id);
          assert.equal(facts.status, 'PendingPayment');
          const accepted = await source.recordPolicyAcceptance({
            bookingKind: 'Flight', bookingId: id, actorId: user.id,
            policyFingerprint: facts.policyFingerprint
          }, scope);
          assert.equal(accepted.accepted, true);
          const confirmed = await source.confirmPaidBooking({
            bookingKind: 'Flight', bookingId: id, paymentId: new Types.ObjectId().toHexString(),
            providerSucceededAt: new Date()
          }, scope);
          assert.equal(confirmed.outcome, 'Confirmed');
        });
      } finally { await fixtureApp.close(); }
      for (let i = 0; i < 11; i++) {
        const seatNumber = String(i + 1) + 'A';
        const assigned = await request(traveller, 'PATCH', '/flight-bookings/' + id + '/seat',
          { segmentIndex: 0, passengerIndex: i, seatNumber }, 200);
        assert.deepEqual(assigned.passengers[i].seats, [{ segmentIndex: 0, seatNumber }]);
      }
      const stored = await connection.collection('flightSeatAssignments').find({ bookingId: new Types.ObjectId(id) }).toArray();
      assert.equal(stored.length, 11);
      assert.deepEqual(stored.map(s => s.seatCode).sort(), passengers.map((_, i) => String(i + 1) + 'A').sort());
      assert.ok(stored.every(s => s.ownerId.toHexString() === user.id));
      const read = await request(traveller, 'GET', '/flight-bookings/' + id, undefined, 200);
      assert.equal(read.summary.status, 'Confirmed');
      assert.equal(read.summary.totalUsdMinor, 220000);
      assert.deepEqual(read.passengers.map(p => p.seats), passengers.map((_, i) => [{ segmentIndex: 0, seatNumber: String(i + 1) + 'A' }]));
      await pageFor(traveller, '/flights/bookings/' + id, async page => {
        const nav = page.getByRole('navigation', { name: 'Assigned passenger seats pages', exact: true });
        const text = i => passengers[i].fullName + ' · ' + flightNumber + ' seat ' + (i + 1) + 'A';
        await check(nav.getByRole('status')).toHaveText('Page 1 of 2 · 1–10 of 11');
        for (let i = 0; i < 10; i++) await check(page.getByText(text(i), { exact: true })).toBeVisible();
        await check(page.getByText(text(10), { exact: true })).toHaveCount(0);
        await button(nav, 'Next').click();
        await check(nav.getByRole('status')).toHaveText('Page 2 of 2 · 11–11 of 11');
        await check(page.getByText(text(10), { exact: true })).toBeVisible();
        for (let i = 0; i < 10; i++) await check(page.getByText(text(i), { exact: true })).toHaveCount(0);
        await check(button(nav, 'Next')).toBeDisabled();
        await button(nav, 'Previous').click();
        await check(nav.getByRole('status')).toHaveText('Page 1 of 2 · 1–10 of 11');
      });
    });

    await run('GEN-05 / GEN-14 filmstrip keyboard reorder', async () => {
      const trip = await request(traveller, 'POST', '/itineraries', {
        title: 'Release fixture Cairo journey', countryCodes: ['EG'], startDate: day(30)
      }, 201);
      const path = '/itineraries/' + trip.id;
      const days = [];
      for (let i = 0; i < 11; i++) days.push(await request(traveller, 'POST', path + '/days', {
        cityId: 'cairo', notes: 'Preserve day ' + (i + 1)
      }, 201));
      await pageFor(traveller, path, async page => {
        const film = page.getByRole('region', { name: 'Itinerary days', exact: true });
        const jump = film.getByRole('combobox', { name: 'Jump to a day', exact: true });
        await check(jump.locator('option')).toHaveCount(11);
        await jump.selectOption(days[9].id);
        const grip = button(film, 'Reorder day 10, Cairo');
        const target = button(film, 'Reorder day 11, Cairo');
        await check(grip).toHaveAttribute('tabindex', '0');
        // Scroll both end-of-strip items into view before the actual keyboard drag.
        // This does not change order or call the application reorder operation.
        await target.scrollIntoViewIfNeeded();
        await grip.scrollIntoViewIfNeeded();
        await grip.focus();
        await check(grip).toBeFocused();
        const geometry = () => film.evaluate(region => {
          const strip = region.querySelector('ol');
          const rect = element => {
            const r = element?.getBoundingClientRect();
            return r ? { left: r.left, right: r.right, top: r.top, bottom: r.bottom } : null;
          };
          return { scrollLeft: strip?.scrollLeft, viewport: rect(strip),
            day10: rect(strip?.children[9]), day11: rect(strip?.children[10]),
            active: document.activeElement?.getAttribute('aria-label'),
            dragging: Array.from(region.querySelectorAll('[data-dragging="true"]')).length };
        });
        console.log('Filmstrip before pickup:', JSON.stringify(await geometry()));
        await page.keyboard.press('Space');
        await check(film.locator('[data-dragging="true"]')).toHaveCount(1);
        // dnd-kit immediately replaces the pickup announcement with the initial collision announcement.
        // CI confirmed the grip is pressed and the live region reports Over day 10.
        await check(grip).toHaveAttribute('aria-pressed', 'true');
        await check(page.getByRole('status').filter({ hasText: /^Over day 10\.$/ })).toHaveCount(1);
        console.log('Filmstrip after pickup:', JSON.stringify(await geometry()));
        await page.keyboard.press('ArrowRight');
        // Wait for the actual collision announcement before dropping.
        await check(page.getByText('Over day 11.', { exact: true })).toHaveCount(1);
        console.log('Filmstrip after ArrowRight:', JSON.stringify(await geometry()));
        const [response] = await Promise.all([
          page.waitForResponse(r => r.request().method() === 'PATCH' &&
            r.url() === apiUrl(path + '/days/reorder'), { timeout: 15000 }),
          page.keyboard.press('Space')
        ]);
        assert.equal(response.status(), 200, await response.text());
        const expected = [...days.slice(0, 9), days[10], days[9]];
        assert.deepEqual(response.request().postDataJSON(), { dayIds: expected.map(d => d.id) });
        await check(film.getByText('Day moved to position 11.', { exact: true })).toBeVisible();
        const persisted = await request(traveller, 'GET', path, undefined, 200);
        assert.deepEqual(persisted.days.map(d => d.id), expected.map(d => d.id));
        assert.deepEqual(persisted.days.map(d => d.notes), expected.map(d => d.notes));
      });
    });

    let hotel, freshStay, heldStay, rooms;
    await run('hotel independent inventory prerequisite', async () => {
      hotel = await request(admin, 'POST', '/hotels', {
        name: 'Release fixture hotel', address: '10 Acceptance Street',
        description: 'Independent responsive inventory fixture', cityId: 'cairo',
        countryCode: 'EG', starClass: 4, amenities: ['WiFi']
      }, 201);
      await moderator(hotelModerator, 'Hotel', hotel.id, 'hotel');
      const base = '/hotels/' + hotel.id;
      await request(hotelModerator, 'PUT', base + '/policies', {
        checkInTime: '14:00', checkOutTime: '11:00',
        tiers: [{ daysBefore: 0, refundPercentage: 100 }]
      }, 200);
      rooms = [];
      for (let i = 0; i < 11; i++) {
        const room = await request(hotelModerator, 'POST', base + '/rooms', {
          roomNumber: String(101 + i), type: 'Double', bedCount: 2,
          maxOccupancy: 3, nightlyPriceUsdMinor: 9000
        }, 201);
        rooms.push(room);
        await request(hotelModerator, 'POST', base + '/rooms/' + room.id + '/availability',
          { ranges: [{ startDate: day(19), endDate: day(28) }] }, 201);
      }
      heldStay = { checkInDate: day(20), checkOutDate: day(22), guests: '11', rooms: '11' };
      const selection = { hotelId: hotel.id, checkInDate: heldStay.checkInDate, checkOutDate: heldStay.checkOutDate,
        rooms: rooms.map(room => ({ roomId: room.id, adultCount: 1, childrenAges: [] })) };
      const quote = await request(traveller, 'POST', '/hotel-bookings/preview', selection, 200);
      assert.equal(quote.totalUsdMinor, 198000);
      const held = await request(traveller, 'POST', '/hotel-bookings',
        { selection, expectedPreviewFingerprint: quote.fingerprint }, 201);
      assert.equal(held.summary.status, 'PendingPayment');
      assert.equal(held.rooms.length, 11);
      const blocked = await request(traveller, 'GET', base + '/rooms/available?' + new URLSearchParams(heldStay), undefined, 200);
      assert.equal(blocked.total, 0, 'Active hold must exclude all eleven rooms');
      assert.deepEqual(blocked.items, []);
      // Same hotel, distinct, bookable dates; original hold remains intact.
      freshStay = { checkInDate: day(24), checkOutDate: day(26), guests: '11', rooms: '11' };
      const first = await request(traveller, 'GET', base + '/rooms/available?' + new URLSearchParams(freshStay), undefined, 200);
      assert.equal(first.total, 11);
      assert.equal(first.items.length, 10);
      assert.ok(first.items.some(room => room.id === rooms[0].id));
    });
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 768, height: 1024 },
      { width: 390, height: 844 }
    ]) {
      await run('GEN-14 / GEN-15 / GEN-16 hotel ' + viewport.width + 'px', async () => {
        assert.ok(hotel && freshStay && rooms, 'Independent inventory prerequisite failed');
        const path = '/hotels/' + hotel.id + '?' + new URLSearchParams(freshStay) + '#rooms';
        await pageFor(traveller, path, async page => {
          await check(heading(page, 'Choose your room.')).toBeVisible();
          const region = page.getByRole('region', { name: 'Choose your room.', exact: true });
          const select = button(region, 'Select room 101');
          await check(select).toHaveCount(1);
          await check(select).toBeVisible();
          await check(select).toBeEnabled();
          await select.scrollIntoViewIfNeeded();
          const bounds = await select.boundingBox();
          assert.ok(bounds && bounds.x >= -1 && bounds.x + bounds.width <= viewport.width + 1, 'Room selection horizontally clipped');
          const widths = await page.evaluate(() => ({
            viewport: document.documentElement.clientWidth,
            document: document.documentElement.scrollWidth, body: document.body.scrollWidth
          }));
          assert.ok(Math.max(widths.document, widths.body) <= widths.viewport + 1, JSON.stringify(widths));
          await select.click();
          await check(button(region, 'Remove room 101')).toHaveAttribute('aria-pressed', 'true');
          await check(heading(page, 'Guests in each room')).toBeVisible();
          await button(region, 'Remove room 101').click();
          await check(select).toHaveAttribute('aria-pressed', 'false');
        }, viewport);
      });
    }
  } finally {
    await Promise.all(contexts.map(ctx => ctx.close()));
  }
  if (failures.length) throw new AggregateError(failures, 'Release remediation incomplete');
}
