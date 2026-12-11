// Issue #86 QA walkthrough (GEN-01, GEN-05, GEN-07, GEN-02, ACC-10, GEN-14 to GEN-17): notifications inbox and navigation
// count, admin audit view, empty/error/loading states, guest return, role access and responsive layout.
// Usage from the repository root, after `npm run build --workspace @giu/api` and `npx playwright install chromium`:
//   node tools/test-browser-shared-systems.mjs <output-directory>
// It writes screenshots and results.json only into <output-directory>. Like tools/test-browser.mjs it uses a disposable
// in-memory MongoDB, starts the API outside the repository (so apps/api/.env is not read) and never touches shared data.
// Data comes from real HTTP events; only the error and loading states are forced by request interception (SYNTHETIC).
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
if (!process.argv[2]) throw new Error('Usage: node tools/test-browser-shared-systems.mjs <output-directory>');
const output = resolve(process.argv[2]);
await mkdir(output, { recursive: true });
const results = [];
const pass = (id, detail) => { results.push({ id, result: 'PASS', detail }); console.log(`PASS ${id}: ${detail}`); };
const observe = (id, detail) => { results.push({ id, result: 'OBSERVED', detail }); console.log(`OBSERVED ${id}: ${detail}`); };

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

const runtimeDirectory = await mkdtemp(join(tmpdir(), 'giu-airbnb-shared-systems-'));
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
      ...(method === 'POST' ? { 'Idempotency-Key': `shared-systems-${keyCounter += 1}` } : {}),
    }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null, cookie: response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ') };
  }
  const login = async (email, password) => { const result = await call('POST', '/auth/login', '', { email, password }); assert.equal(result.status, 200, email); return result.cookie; };
  const admin = await login('admin@example.com', 'Admin12345');

  const travellerEmail = 'walkthrough@example.com', travellerPassword = 'Walkthrough123';
  const registered = await call('POST', '/auth/register', '', { name: 'Walkthrough Traveller', email: travellerEmail, password: travellerPassword, consent: true });
  assert.equal(registered.status, 201);
  const travellerId = registered.body.id;

  browser = await chromium.launch({ headless: true });
  async function signedInPage(email, password, landing, heading) {
    const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
    await page.goto(`${webOrigin}/account`);
    await page.locator('#login-email').fill(email); await page.locator('#login-password').fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    if (landing) await page.waitForURL(`${webOrigin}${landing}`);
    else await page.getByRole('heading', { level: 1, name: heading, exact: true }).waitFor();
    return page;
  }
  const rows = page => page.locator('.aero-notification-row');
  const inboxPager = page => page.getByRole('navigation', { name: 'Notifications pages' });

  // 1. Empty state.
  let traveller = await signedInPage(travellerEmail, travellerPassword, null, 'Walkthrough Traveller');
  await traveller.goto(`${webOrigin}/notifications`);
  await expect(traveller.getByText('Your inbox is empty.')).toBeVisible();
  await expect(traveller.getByRole('status').filter({ hasText: 'unread' })).toHaveText('0 unread');
  pass('inbox-empty', 'new traveller sees "Your inbox is empty." and "0 unread"');

  // 2. Ten real AccountStatusChange notifications (5 suspend/reactivate pairs, ending Active).
  for (let index = 1; index <= 10; index += 1) {
    const action = index % 2 === 1 ? 'suspend' : 'reactivate';
    const changed = await call('PATCH', `/admin/accounts/${travellerId}/${action}`, admin, { confirmed: true, reason: `Walkthrough status check ${index}` });
    assert.equal(changed.status, 200, `${action} ${index}`);
  }
  traveller = await signedInPage(travellerEmail, travellerPassword, null, 'Walkthrough Traveller');
  await traveller.goto(`${webOrigin}/notifications`);
  await expect(rows(traveller)).toHaveCount(10);
  await expect(inboxPager(traveller)).toHaveCount(0);
  await expect(traveller.getByRole('status').filter({ hasText: 'unread' })).toHaveText('10 unread');
  pass('inbox-exactly-10', '10 real notices fit one page; no pagination control is shown; "10 unread"');

  // 3. The 11th real notice: the traveller holds a seat and the admin deactivates that airline.
  const airline = await call('POST', '/airlines', admin, { name: 'Walkthrough Air', code: 'WA' });
  assert.equal(airline.status, 201, JSON.stringify(airline.body));
  const moderatorEmail = 'walkthrough-moderator@example.com';
  assert.equal((await call('POST', '/admin/moderators', admin, { name: 'Walkthrough Moderator', email: moderatorEmail, role: 'AirlineModerator', providerId: airline.body.id, temporaryPassword: 'Temporary123' })).status, 201);
  const temporary = await login(moderatorEmail, 'Temporary123');
  assert.equal((await call('PATCH', '/auth/change-password', temporary, { currentPassword: 'Temporary123', newPassword: 'Moderator12345' })).status, 204);
  const host = await login(moderatorEmail, 'Moderator12345');
  assert.equal((await call('PUT', `/airlines/${airline.body.id}/baggage-policy`, host, { extraBagUnitPriceUsdMinor: 3000, maxExtraBagCount: 2 })).status, 200);
  assert.equal((await call('PUT', `/airlines/${airline.body.id}/cancellation-policy`, host, { tiers: [{ daysBefore: 7, refundPercentage: 100 }] })).status, 200);
  const flight = await call('POST', '/flights', host, { flightNumber: 'WA100', departureAirportCode: 'CAI', arrivalAirportCode: 'LHR',
    departureLocal: { date: '2030-06-01', time: '10:00' }, arrivalLocal: { date: '2030-06-01', time: '14:30' } });
  assert.equal(flight.status, 201, JSON.stringify(flight.body));
  assert.equal((await call('POST', `/flights/${flight.body.id}/cabins`, host, { cabinClass: 'Economy', capacity: 6, fareUsdMinor: 20000, freeBagCount: 1, maxBagWeightKg: 23 })).status, 201);
  const travellerApi = await login(travellerEmail, travellerPassword);
  const selection = { segments: [{ flightId: flight.body.id, cabinClass: 'Economy' }], passengers: [{ fullName: 'Ada Adult', birthDate: '1990-05-01', documentNumber: 'P1234567', extraBags: 0, bagWeightKg: 0 }] };
  const preview = await call('POST', '/flight-bookings', travellerApi, selection);
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal((await call('POST', '/flight-bookings/hold', travellerApi, { selection, expectedPreviewFingerprint: preview.body.fingerprint })).status, 201);
  assert.equal((await call('PATCH', `/admin/providers/Airline/${airline.body.id}/deactivate`, admin, { confirmed: true, reason: 'Walkthrough provider check' })).status, 200);

  await traveller.reload();
  await expect(rows(traveller)).toHaveCount(10);
  await expect(traveller.getByRole('status').filter({ hasText: 'unread' })).toHaveText('11 unread');
  await expect(inboxPager(traveller).getByRole('status')).toHaveText('Page 1 of 2');
  await expect(rows(traveller).first().locator('.aero-notification-message')).toHaveText('The airline associated with this notification has been deactivated. Reason: Walkthrough provider check');
  pass('provider-notice-wording', 'the airline deactivation reads "The airline associated with this notification has been deactivated. Reason: Walkthrough provider check"');
  await inboxPager(traveller).getByRole('button', { name: 'Next' }).click();
  await expect(inboxPager(traveller).getByRole('status')).toHaveText('Page 2 of 2');
  await expect(rows(traveller)).toHaveCount(1);
  await expect(rows(traveller).first()).toContainText('Walkthrough status check 1');
  const focusAfterNext = await traveller.evaluate(() => document.activeElement?.getAttribute('aria-label'));
  assert.equal(focusAfterNext, 'Notifications results');
  await expect(inboxPager(traveller).getByRole('button', { name: 'Next' })).toBeDisabled();
  pass('inbox-10-11', '11 notices: page 1 has 10 (newest first), page 2 has exactly the oldest; Next moves focus to the results; Next disabled on the last page');

  // 4. Mark as read with the keyboard; focus moves to the message; the inbox and navigation counts follow; persists after reload.
  const navLink = traveller.getByRole('navigation', { name: 'Account' }).getByRole('link', { name: /^Updates/ });
  await expect(navLink).toHaveAccessibleName('Updates, 11 unread');
  const oldest = rows(traveller).first();
  await oldest.getByRole('button', { name: 'Mark as read' }).focus();
  await traveller.keyboard.press('Enter');
  await expect(traveller.getByRole('status').filter({ hasText: 'unread' })).toHaveText('10 unread');
  await expect(oldest.locator('.aero-notification-read')).toHaveText('Read');
  const focusAfterRead = await traveller.evaluate(() => document.activeElement?.className ?? '');
  assert.ok(focusAfterRead.includes('aero-notification-message'), `focus after mark-read: ${focusAfterRead}`);
  await expect(navLink).toHaveAccessibleName('Updates, 10 unread');
  await expect(navLink.locator('.aero-unread-count')).toHaveText('10');
  pass('nav-unread-badge', 'the navigation shows "Updates" with a badge; its name changes from "Updates, 11 unread" to "Updates, 10 unread" on mark-as-read without a reload');
  await traveller.reload();
  await expect(traveller.getByRole('status').filter({ hasText: 'unread' })).toHaveText('10 unread');
  await inboxPager(traveller).getByRole('button', { name: 'Next' }).click();
  await expect(rows(traveller).first().locator('.aero-notification-read')).toHaveText('Read');
  pass('inbox-mark-read', 'Enter on "Mark as read" lowers the count 11->10, focus moves to the message, and Read persists after reload');

  // 5. SYNTHETIC error and loading states via request interception.
  const firstPage = /\/api\/notifications\?page=1$/;
  await traveller.route(firstPage, route => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'SYNTHETIC_FAILURE', message: 'Synthetic failure' }) }));
  await traveller.reload();
  const inboxAlert = traveller.getByRole('group', { name: 'Notifications results' }).getByRole('alert');
  await expect(inboxAlert).toBeVisible();
  await expect(traveller.getByRole('button', { name: 'Retry loading' })).toBeVisible();
  const errorText = await inboxAlert.textContent();
  await traveller.unroute(firstPage);
  await traveller.getByRole('button', { name: 'Retry loading' }).click();
  await expect(rows(traveller)).toHaveCount(10);
  pass('inbox-error-state', `SYNTHETIC 500 shows an alert ("${errorText?.trim()}") and "Retry loading", which recovers the list`);
  await traveller.route(firstPage, async route => { await new Promise(ok => setTimeout(ok, 1500)); await route.continue(); });
  await traveller.reload();
  await expect(traveller.getByRole('group', { name: 'Notifications results' }).getByText('Loading…')).toBeVisible();
  await expect(rows(traveller)).toHaveCount(10);
  await traveller.unroute(firstPage);
  pass('inbox-loading-state', 'SYNTHETIC 1.5 s delay shows "Loading…" until the list arrives');

  // 6. Guest return and role access.
  const guest = await (await browser.newContext()).newPage();
  await guest.goto(`${webOrigin}/notifications`);
  await expect(guest.getByRole('heading', { name: 'Sign in to see your notifications' })).toBeVisible();
  await guest.getByRole('link', { name: 'Sign in or register' }).click();
  await guest.waitForURL(/\/account\?returnTo=%2Fnotifications/);
  await guest.locator('#login-email').fill(travellerEmail); await guest.locator('#login-password').fill(travellerPassword);
  await guest.getByRole('button', { name: 'Sign in', exact: true }).click();
  await guest.waitForURL(`${webOrigin}/notifications`);
  await expect(rows(guest)).toHaveCount(10);
  pass('guest-return', 'a guest on /notifications is asked to sign in and returns to /notifications after login');
  await traveller.goto(`${webOrigin}/admin`);
  await expect(traveller.getByRole('heading', { name: 'Administrators only', exact: true })).toBeVisible();
  pass('role-access', 'a traveller opening /admin sees "Administrators only"');

  // 7. Admin audit view.
  const adminPage = await signedInPage('admin@example.com', 'Admin12345', '/admin');
  await adminPage.getByRole('button', { name: 'Audit log', exact: true }).click();
  const auditGroup = adminPage.getByRole('group', { name: 'Audit log results' });
  const auditRows = auditGroup.locator('li');
  const auditPager = adminPage.getByRole('navigation', { name: 'Audit log pages' });
  await expect(auditRows).toHaveCount(10);
  const createdRow = auditRows.filter({ has: adminPage.getByRole('heading', { name: 'Account Created', exact: true }) }).first();
  await expect(createdRow.locator('p').first()).toHaveText('Account Created');
  await expect(auditGroup).not.toContainText('AccountCreated');
  pass('audit-readable-reason', 'the moderator-creation record shows the readable reason "Account Created", never the raw "AccountCreated"');
  const auditPages = await auditPager.getByRole('status').textContent();
  assert.match(auditPages ?? '', /^Page 1 of [2-9]\d*$/);
  await auditPager.getByRole('button', { name: 'Next' }).click();
  await expect(auditPager.getByRole('status')).toHaveText(/^Page 2 of /);
  assert.ok(await auditRows.count() >= 1);
  pass('audit-populated-paged', `real admin actions fill the audit log: 10 rows on page 1, "${auditPages}", page 2 reachable`);
  const filters = adminPage.getByRole('form', { name: 'Filter audit log' });
  const submitFilters = () => filters.getByRole('button', { name: 'Filter audit log' }).click();
  await filters.locator('select[name="action"]').selectOption('AccountSuspended');
  await submitFilters();
  await expect(auditRows).toHaveCount(5);
  await expect(auditPager).toHaveCount(0);
  pass('audit-filter-action', 'Action = AccountSuspended shows exactly the 5 real suspensions, one page');
  await filters.locator('select[name="action"]').selectOption('ProviderStatusChanged');
  await filters.locator('select[name="targetKind"]').selectOption('Airline');
  await submitFilters();
  await expect(auditRows).toHaveCount(1);
  await expect(auditRows.first()).toContainText('Walkthrough provider check');
  pass('audit-filter-target', 'Action = ProviderStatusChanged and Target type = Airline shows the one airline deactivation with its reason');
  await filters.locator('select[name="action"]').selectOption('RoomDeleted');
  await filters.locator('select[name="targetKind"]').selectOption('');
  await submitFilters();
  await expect(auditGroup.getByText('No audit records match these filters.')).toBeVisible();
  pass('audit-empty-state', 'a filter with no matches shows "No audit records match these filters."');
  await filters.locator('select[name="action"]').selectOption('');
  await filters.locator('input[name="from"]').fill('2030-01-02');
  await filters.locator('input[name="to"]').fill('2030-01-01');
  await submitFilters();
  await expect(adminPage.getByText('The end date cannot be before the start date.')).toBeVisible();
  assert.equal(await filters.locator('input[name="from"]').inputValue(), '2030-01-02');
  pass('audit-invalid-dates', 'a reversed date range shows "The end date cannot be before the start date." and keeps the typed dates');
  await filters.locator('input[name="from"]').fill(''); await filters.locator('input[name="to"]').fill('');
  const actorInput = filters.locator('input[name="actorId"]');
  const actorMessage = 'Enter a 24-character actor ID using only the digits 0-9 and the letters a-f.';
  await actorInput.fill('not-an-id');
  await submitFilters();
  await expect(actorInput).toHaveAttribute('aria-invalid', 'true');
  const describedBy = await actorInput.getAttribute('aria-describedby');
  assert.ok(describedBy, 'the actor ID field is described by its error');
  await expect(adminPage.locator(`[id="${describedBy}"]`)).toHaveText(actorMessage);
  await expect(adminPage.locator(`[id="${describedBy}"]`)).toHaveAttribute('role', 'alert');
  assert.equal(await actorInput.inputValue(), 'not-an-id');
  pass('audit-invalid-actor', `an invalid actor ID shows "${actorMessage}" at its field (aria-invalid=true, role=alert) and keeps the typed value`);

  // 8. Responsive layout and navigation at desktop, tablet and phone widths.
  await actorInput.fill(''); await submitFilters(); await expect(auditRows).toHaveCount(10);
  for (const [name, width, height] of [['desktop', 1440, 900], ['tablet', 768, 1024], ['phone', 390, 844]]) {
    for (const [label, page, path] of [['inbox', traveller, '/notifications'], ['admin-audit', adminPage, null]]) {
      await page.setViewportSize({ width, height });
      if (path) { await page.goto(`${webOrigin}${path}`); await expect(rows(page)).toHaveCount(10); }
      const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
      assert.ok(fits, `${label} fits ${name} width ${width}`);
      await page.screenshot({ path: join(output, `${label}-${width}.png`), fullPage: true });
    }
    pass(`layout-${name}`, `inbox and admin audit view have no horizontal overflow at ${width}px; screenshots saved`);
  }
  const toggle = traveller.locator('.aero-menu-toggle');
  await expect(toggle).toBeVisible();
  await toggle.focus(); await traveller.keyboard.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(navLink).toBeVisible();
  await expect(navLink).toHaveAccessibleName('Updates, 10 unread');
  await traveller.screenshot({ path: join(output, 'menu-open-390.png') });
  pass('phone-menu', 'at 390px the menu opens from the keyboard (aria-expanded=true) and shows "Updates, 10 unread"');
  await traveller.keyboard.press('Escape');
  observe('phone-menu-escape', `after Escape the menu toggle has aria-expanded=${await toggle.getAttribute('aria-expanded')}`);

  await writeFile(join(output, 'results.json'), JSON.stringify({ database: database.databaseName, results }, null, 2));
  console.log(`DONE ${results.filter(item => item.result === 'PASS').length} PASS, ${results.filter(item => item.result === 'OBSERVED').length} OBSERVED`);
} catch (error) {
  console.error(logs.join('').slice(-5000)); throw error;
} finally {
  if (browser) await browser.close(); await stop(web); await stop(api);
  if (connection) await connection.close(); await database.server.stop();
  await rm(runtimeDirectory, { recursive: true, force: true });
}
