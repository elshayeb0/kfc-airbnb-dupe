import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import mongoose from 'mongoose';
import sharp from 'sharp';
import { chromium, expect } from '@playwright/test';
import { JwtService } from '@nestjs/jwt';
import { isolatedProviderEnvironment, startTestDatabase, testEnvironment } from '../apps/api/test/helpers.mjs';
import { setupCollections } from '../apps/api/dist/setup/model-registry.js';
import { seedReferenceData } from '../apps/api/dist/setup/reference-seed.js';

async function freePort() {
  const server = createServer();
  server.listen(0, 'localhost'); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address === 'object');
  const port = address.port; await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())); return port;
}
async function waitFor(url, child) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if ((child.exitCode !== null || child.signalCode !== null)) throw new Error(`Development process exited with code ${child.exitCode}`);
    try { const response = await fetch(url); if (response.ok) return; } catch (error) { if (!(error instanceof TypeError)) throw error; }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error(`Development process did not become ready at ${url}`);
}
async function stop(child) {
  if (!child || (child.exitCode !== null || child.signalCode !== null)) return;
  child.kill('SIGTERM');
  await Promise.race([once(child, 'exit'), new Promise(resolve => setTimeout(resolve, 5000))]);
  if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await once(child, 'exit'); }
}
const runtimeDirectory = await mkdtemp(join(tmpdir(), 'giu-airbnb-browser-'));
const database = await startTestDatabase();
let connection, api, web, browser;
const logs = [];
function capture(child) { for (const stream of [child.stdout, child.stderr]) stream?.on('data', data => { logs.push(data.toString()); if (logs.length > 40) logs.shift(); }); }
try {
  connection = await mongoose.createConnection(database.uri, { dbName: database.databaseName, autoIndex: false, autoCreate: false }).asPromise();
  await setupCollections(connection);
  await seedReferenceData(connection, resolve('docs/requirements/reference-data.json'));
  // GEN-05: deterministic FX prerequisite, exclusively in the disposable
  // replica set created above. These rates are fixtures, not market data.
  // Follow the stored Decimal128 snapshot shape used by itineraries-budgets.test.mjs.
  assert.match(database.databaseName, /^giu_airbnb_test_[a-f0-9]{32}$/);
  assert.equal(connection.name, database.databaseName);
  const fixtureRates = { AED: '4', EGP: '50', EUR: '0.5', GBP: '0.8', JPY: '150', SAR: '3.75', USD: '1' };
  const supportedCodes = await connection.collection('supportedCurrencies').distinct('_id');
  assert.deepEqual([...supportedCodes].sort(), Object.keys(fixtureRates).sort(), 'FX fixture must cover every seeded supported currency');
  const fixtureNow = new Date();
  const fixtureDay = fixtureNow.toISOString().slice(0, 10);
  const fixtureRateDate = new Date(fixtureDay + 'T00:00:00Z');
  const fxSnapshots = connection.collection('exchangeRateSnapshots');
  assert.equal(await fxSnapshots.countDocuments({}), 0, 'FX fixture requires a fresh disposable database');
  await fxSnapshots.insertOne({
    _id: new mongoose.Types.ObjectId(), baseCurrency: 'USD', cacheDay: fixtureDay,
    rateDate: fixtureRateDate, fetchedAt: fixtureNow, createdAt: fixtureNow, provider: 'FXRatesAPI',
    rates: Object.fromEntries(Object.entries(fixtureRates).map(([code, rate]) => [code, mongoose.Types.Decimal128.fromString(rate)])),
  });
  console.log('GEN-05 FX fixture: complete seven-currency synthetic snapshot seeded in disposable MongoDB');
  const apiPort = await freePort(), webPort = await freePort();
  const apiOrigin = `http://localhost:${apiPort}`, webOrigin = `http://localhost:${webPort}`;
  const env = { ...process.env, ...testEnvironment(database), ...isolatedProviderEnvironment, API_PORT: String(apiPort), API_ORIGIN: apiOrigin, WEB_ORIGIN: webOrigin };
  api = spawn(process.execPath, [resolve('apps/api/dist/main.js')], { cwd: runtimeDirectory, env, stdio: ['ignore', 'pipe', 'pipe'] }); capture(api);
  await waitFor(`${apiOrigin}/api/health/ready`, api);
  web = spawn(process.execPath, [resolve('node_modules/next/dist/bin/next'), 'dev', '--hostname', 'localhost', '--port', String(webPort)], { cwd: resolve('apps/web'), env: { ...process.env, NODE_ENV: 'development', API_INTERNAL_URL: apiOrigin }, stdio: ['ignore', 'pipe', 'pipe'] }); capture(web);
  await waitFor(webOrigin, web);
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext(); const page = await context.newPage();
  await page.goto(webOrigin);
  await page.locator('main#main.aero-home').waitFor({ timeout: 30_000 });
  await expect(page.locator('#main')).toHaveCount(1, { timeout: 30_000 });
  await expect(page.getByRole('main')).toHaveCount(1, { timeout: 30_000 });
  console.log('Homepage readiness: one main id and one accessible main landmark');
  const seededCountries = await page.request.get(webOrigin + '/api/reference/countries');
  assert.equal(seededCountries.status(), 200);
  const countryPage = await seededCountries.json();
  assert.equal(countryPage.total, 8);
  assert.ok(countryPage.items.some(item => item.id === 'EG' && item.name === 'Egypt'));
  console.log('Browser smoke: reference data loaded through the same-origin API');
  await page.goto(`${webOrigin}/account`);
  await page.locator('details.aero-account-register > summary').click();
  await page.locator('#register-name').fill('Browser Traveller');
  await page.locator('#register-email').fill('browser@example.com');
  await page.locator('#register-password').fill('Browser12345');
  await page.locator('#register-consent').check();
  await page.getByRole('button', { name: 'Register', exact: true }).click();
  await page.getByText('Account created for Browser Traveller.', { exact: false }).waitFor();
  console.log('Browser smoke: registration passed');
  await page.locator('#register-name').fill('Retained Name');
  await page.locator('#register-email').fill('BROWSER@example.com');
  await page.locator('#register-password').fill('Retained12345');
  await page.locator('#register-consent').check();
  await page.getByRole('button', { name: 'Register', exact: true }).click();
  await page.locator('#register-email-error').waitFor();
  assert.equal(await page.locator('#register-email-error').textContent(), 'An account with this email already exists');
  assert.equal(await page.locator('#register-email').getAttribute('aria-invalid'), 'true');
  assert.equal(await page.locator('#register-name').inputValue(), 'Retained Name');
  assert.equal(await page.locator('#register-email').inputValue(), 'BROWSER@example.com');
  assert.equal(await page.locator('#register-password').inputValue(), 'Retained12345');
  assert.equal(await page.locator('#register-consent').isChecked(), true);
  console.log('Browser smoke: duplicate email is shown at its field and failed input values are retained');

  await page.locator('#login-email').fill('browser@example.com');
  await page.locator('#login-password').fill('Browser12345');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('heading', { level: 1, name: 'Browser Traveller', exact: true }).waitFor();
  console.log('Browser smoke: sign-in passed');

  // ACC-09 / GEN-02: real backend validation, inline feedback and recovery.
  const profilePanel = page.locator('.aero-account-profile');
  const profileName = profilePanel.locator('input[name="name"]');
  const profilePhone = profilePanel.locator('input[name="phone"]');
  const profileCurrency = profilePanel.locator('select[name="currency"]');
  const saveProfile = profilePanel.getByRole('button', {
    name: 'Save profile', exact: true
  });

  await profileName.waitFor();
  await profileCurrency.locator('option[value="EUR"]').waitFor({
    state: 'attached'
  });

  const profileBeforeResponse = await context.request.get(
    `${webOrigin}/api/users/me`
  );
  assert.equal(profileBeforeResponse.status(), 200);
  const profileBefore = await profileBeforeResponse.json();

  const alternateCurrency =
    profileBefore.preferredCurrency === 'EUR' ? 'USD' : 'EUR';

  await profileName.fill('Retained Profile Name');
  await profilePhone.fill('invalid-phone');
  await profileCurrency.selectOption(alternateCurrency);

  const [invalidProfile] = await Promise.all([
    page.waitForResponse(response =>
      response.url() === `${webOrigin}/api/users/me` &&
      response.request().method() === 'PATCH'
    ),
    saveProfile.click()
  ]);

  assert.equal(invalidProfile.status(), 400);

  const rejection = await invalidProfile.json();
  const phoneError = rejection.fieldErrors.find(
    error => error.field === 'phone'
  );
  assert.ok(phoneError?.message);

  await profilePanel.locator(
    'input[name="phone"][aria-invalid="true"]'
  ).waitFor();

  const associatedError = await profilePhone.evaluate(input => {
    const ids = (input.getAttribute('aria-describedby') || '')
      .split(/\s+/).filter(Boolean);

    return ids.map(id => document.getElementById(id))
      .filter(Boolean)
      .map(element => ({
        text: element.textContent,
        role: element.getAttribute('role')
      }));
  });

  assert.ok(associatedError.some(error =>
    error.text.includes(phoneError.message) &&
    error.role === 'alert'
  ));

  assert.equal(await profileName.inputValue(), 'Retained Profile Name');
  assert.equal(await profilePhone.inputValue(), 'invalid-phone');
  assert.equal(await profileCurrency.inputValue(), alternateCurrency);

  const unchanged = await (
    await context.request.get(`${webOrigin}/api/users/me`)
  ).json();

  for (const key of ['name', 'phone', 'preferredCurrency']) {
    assert.equal(unchanged[key], profileBefore[key]);
  }

  await profilePhone.fill('+201000000000');
  assert.notEqual(await profilePhone.getAttribute('aria-invalid'), 'true');

  await profileName.fill(profileBefore.name);
  await profileCurrency.selectOption(profileBefore.preferredCurrency);

  const [validProfile] = await Promise.all([
    page.waitForResponse(response =>
      response.url() === `${webOrigin}/api/users/me` &&
      response.request().method() === 'PATCH'
    ),
    saveProfile.click()
  ]);

  assert.equal(validProfile.status(), 200);
  await profilePanel.getByText('Profile saved.', {
    exact: true
  }).waitFor();

  const persistedProfile = await (
    await context.request.get(`${webOrigin}/api/users/me`)
  ).json();

  assert.equal(persistedProfile.phone, '+201000000000');
  assert.equal(persistedProfile.name, profileBefore.name);
  assert.equal(
    persistedProfile.preferredCurrency,
    profileBefore.preferredCurrency
  );

  console.log(
    'GEN-02 profile validation passed: backend rejection, ' +
    'inline association, retained values, unchanged rejected state ' +
    'and successful recovery'
  );

  const credentials = (await context.cookies()).filter(cookie => cookie.name.startsWith('__Host-travel_'));
  assert.equal(credentials.length, 2);
  assert.ok(credentials.every(cookie => cookie.expires - Date.now() / 1000 > 3500));
  assert.ok(credentials.every(cookie => cookie.httpOnly && cookie.secure && cookie.sameSite === 'Strict' && cookie.path === '/'));
  assert.equal(await page.evaluate(() => document.cookie.includes('travel_')), false);
  assert.deepEqual(await page.evaluate(() => ({ local: Object.keys(localStorage), session: Object.keys(sessionStorage) })), { local: [], session: [] });
  // Exercise the real frontend's refresh path using a legitimately signed, expired test access token.
  const storedSession = await connection.collection('authSessions').findOne({ revokedAt: null }); assert.ok(storedSession);
  const jwt = new JwtService({ secret: env.AUTH_SECRET });
  const expired = await jwt.signAsync({ sub: storedSession.userId.toString(), sid: storedSession._id.toString() }, { algorithm: 'HS256', expiresIn: -1, issuer: 'giu-airbnb', audience: 'giu-airbnb-web' });
  const accessCookie = credentials.find(cookie => cookie.name === '__Host-travel_access'); assert.ok(accessCookie);
  await context.addCookies([{ ...accessCookie, value: expired }]);
  await page.reload(); await page.getByRole('heading', { level: 1, name: 'Browser Traveller', exact: true }).waitFor();
  console.log('Browser smoke: expired-access refresh passed under StrictMode');
  const hostile = await fetch(`${apiOrigin}/api/auth/logout`, { method: 'POST', headers: { Origin: 'https://hostile.example', 'Content-Type': 'application/json' }, body: '{}' }); assert.equal(hostile.status, 403);
  const second = await context.newPage(); await second.goto(`${webOrigin}/account`); await second.getByRole('heading', { level: 1, name: 'Browser Traveller', exact: true }).waitFor();
  const activeCookies = await context.cookies();
  const activeAccess = activeCookies.find(cookie => cookie.name === '__Host-travel_access'); assert.ok(activeAccess);
  await context.addCookies([{ ...activeAccess, value: expired }]);
  await Promise.all([page.reload(), second.getByRole('button', { name: 'Sign out', exact: true }).click()]);
  await second.getByText('You have signed out.', { exact: true }).waitFor();
  assert.equal((await context.request.get(`${webOrigin}/api/auth/me`)).status(), 401);
  await page.reload(); await page.locator('#login-email').waitFor();
  console.log('Browser smoke: concurrent refresh/logout passed');
  // A stale signed-out tab can sign in as another user while the current tab refreshes.
  await second.reload();
  await second.locator('details.aero-account-register > summary').click();
  await second.locator('#register-name').fill('Second Traveller');
  await second.locator('#register-email').fill('second@example.com');
  await second.locator('#register-password').fill('Second12345');
  await second.locator('#register-consent').check();
  await second.getByRole('button', { name: 'Register', exact: true }).click();
  await second.getByText('Account created for Second Traveller.', { exact: false }).waitFor();
  await second.locator('#login-email').fill('second@example.com'); await second.locator('#login-password').fill('Second12345');
  await page.locator('#login-email').fill('browser@example.com'); await page.locator('#login-password').fill('Browser12345');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click(); await page.getByRole('heading', { level: 1, name: 'Browser Traveller', exact: true }).waitFor();
  const latest = await context.cookies(); const currentAccess = latest.find(cookie => cookie.name === '__Host-travel_access'); assert.ok(currentAccess);
  const latestSession = await connection.collection('authSessions').findOne({ userId: storedSession.userId, revokedAt: null }); assert.ok(latestSession);
  const expiredCurrent = await jwt.signAsync({ sub: latestSession.userId.toString(), sid: latestSession._id.toString() }, { algorithm: 'HS256', expiresIn: -1, issuer: 'giu-airbnb', audience: 'giu-airbnb-web' });
  await context.addCookies([{ ...currentAccess, value: expiredCurrent }]);
  await Promise.all([page.reload(), second.getByRole('button', { name: 'Sign in', exact: true }).click()]);
  await second.getByRole('heading', { level: 1, name: 'Second Traveller', exact: true }).waitFor();
  assert.equal((await (await context.request.get(`${webOrigin}/api/auth/me`)).json()).name, 'Second Traveller');
  await page.reload(); await page.getByRole('heading', { level: 1, name: 'Second Traveller', exact: true }).waitFor();
  await second.getByRole('button', { name: 'Sign out', exact: true }).click();
  await second.getByText('You have signed out.', { exact: true }).waitFor();
  await page.reload(); await page.locator('#login-email').waitFor();
  console.log('Browser smoke: concurrent refresh/sign-in passed');
  // BLG-02/08/09: a guest browses travel stories created through the real API.
  const apiHeaders = { 'Content-Type': 'application/json', Origin: webOrigin };
  const storyRegistration = await fetch(`${apiOrigin}/api/auth/register`, { method: 'POST', headers: apiHeaders, body: JSON.stringify({ name: 'Story Author', email: 'story@example.com', password: 'Story12345', consent: true }) });
  assert.equal(storyRegistration.status, 201);
  async function signInStoryAuthor() {
    const response = await fetch(`${apiOrigin}/api/auth/login`, { method: 'POST', headers: apiHeaders, body: JSON.stringify({ email: 'story@example.com', password: 'Story12345' }) });
    assert.equal(response.status, 200);
    return response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  }
  const storyCookie = await signInStoryAuthor();
  async function createStory(title, tags, publicationStatus) {
    // Late fixtures must not reuse a captured five-minute access credential.
    const cookie = await signInStoryAuthor();
    const response = await fetch(`${apiOrigin}/api/posts`, {
      method: 'POST', headers: { ...apiHeaders, Cookie: cookie, 'Idempotency-Key': `browser-${title}` },
      body: JSON.stringify({ title, body: `Story of ${title}.`, tags, publicationStatus }),
    });
    assert.equal(response.status, 201);
    return (await response.json()).summary.id;
  }
  const nileId = await createStory('Nile sunrise', ['egypt', 'river'], 'Published');
  await createStory('Alps hike', ['switzerland'], 'Published');
  const draftId = await createStory('Secret plans', ['egypt'], 'Draft');
  const guest = await (await browser.newContext()).newPage();
  await guest.goto(webOrigin);
  await guest.getByRole('navigation', { name: 'Explore aero' }).getByRole('link', { name: 'Community', exact: true }).click();
  await guest.waitForURL(`${webOrigin}/posts`);
  await guest.getByRole('heading', { name: 'Travel stories.', exact: true }).waitFor();
  await guest.getByRole('link', { name: 'Nile sunrise', exact: true }).waitFor();
  await guest.getByRole('link', { name: 'Alps hike', exact: true }).waitFor();
  assert.equal(await guest.getByText('Secret plans').count(), 0);
  console.log('Browser smoke: guest feed lists published stories only');
  await guest.getByRole('searchbox', { name: 'Search stories' }).fill('nile');
  await guest.getByRole('button', { name: 'Search stories', exact: true }).click();
  await guest.getByRole('link', { name: 'Alps hike', exact: true }).waitFor({ state: 'detached' });
  await guest.getByRole('link', { name: 'Nile sunrise', exact: true }).waitFor();
  console.log('Browser smoke: keyword search narrows the feed');
  await guest.getByRole('link', { name: '#river', exact: true }).first().click();
  await guest.waitForURL(`${webOrigin}/tags/river`);
  await guest.getByRole('heading', { name: '#river', exact: true }).waitFor();
  await guest.getByRole('link', { name: 'Nile sunrise', exact: true }).click();
  await guest.waitForURL(`${webOrigin}/posts/${nileId}`);
  await guest.getByRole('heading', { name: 'Nile sunrise', exact: true }).waitFor();
  await guest.getByText('Story of Nile sunrise.', { exact: true }).waitFor();
  await guest.getByText('Story Author', { exact: false }).first().waitFor();
  console.log('Browser smoke: tag page and post page open from links');
  await guest.goto(`${webOrigin}/posts/${draftId}`);
  await guest.getByRole('heading', { name: 'Post not found', exact: true }).waitFor();
  await guest.goto(`${webOrigin}/tags/no-such-tag`);
  await guest.getByText('No stories yet', { exact: false }).waitFor();
  await guest.setViewportSize({ width: 390, height: 844 });
  await guest.goto(`${webOrigin}/posts`);
  await guest.getByRole('link', { name: 'Nile sunrise', exact: true }).waitFor();
  assert.ok(await guest.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  console.log('Browser smoke: hidden drafts are not found, empty tags are friendly and the feed fits a phone');

  // BLG-01/03/04: the author writes, edits, unpublishes and deletes a story through the screens.
  await guest.goto(`${webOrigin}/posts/${nileId}`);
  await guest.getByRole('heading', { name: 'Nile sunrise', exact: true }).waitFor();
  assert.equal(await guest.getByRole('link', { name: 'Edit', exact: true }).count(), 0);
  assert.equal(await guest.getByRole('button', { name: 'Delete story', exact: true }).count(), 0);
  await guest.goto(`${webOrigin}/posts/mine`);
  await guest.getByText('Sign in to manage your stories', { exact: false }).waitFor();
  const author = await (await browser.newContext()).newPage();
  await author.goto(`${webOrigin}/account`);
  await author.locator('#login-email').fill('story@example.com');
  await author.locator('#login-password').fill('Story12345');
  await author.getByRole('button', { name: 'Sign in', exact: true }).click();
  await author.getByRole('heading', { level: 1, name: 'Story Author', exact: true }).waitFor();
  await author.goto(`${webOrigin}/posts`);
  await author.getByRole('link', { name: 'Write a story', exact: true }).click();
  await author.waitForURL(`${webOrigin}/posts/new`);
  await author.getByLabel('Story', { exact: true }).fill('Stars over the White Desert.');
  await author.getByLabel('Tags', { exact: true }).fill('egypt, Desert');
  await author.getByRole('button', { name: 'Publish', exact: true }).click();
  await author.locator('#post-title-error').waitFor();
  assert.equal(await author.getByLabel('Story', { exact: true }).inputValue(), 'Stars over the White Desert.');
  assert.equal(await author.getByLabel('Tags', { exact: true }).inputValue(), 'egypt, Desert');
  assert.equal(await author.getByLabel('Title', { exact: true }).getAttribute('aria-invalid'), 'true');
  console.log('Browser smoke: a missing title is shown at its field and the typed story is kept');
  await author.getByLabel('Title', { exact: true }).fill('Desert night sky');
  await author.getByRole('button', { name: 'Publish', exact: true }).click();
  await author.waitForURL(/\/posts\/[0-9a-f]{24}$/);
  const desertId = author.url().split('/').pop();
  await author.getByRole('heading', { name: 'Desert night sky', exact: true }).waitFor();
  await author.getByRole('link', { name: '#desert', exact: true }).waitFor();
  console.log('Browser smoke: the author publishes a story');
  await author.getByRole('link', { name: 'Edit', exact: true }).click();
  await author.waitForURL(`${webOrigin}/posts/${desertId}/edit`);
  await author.getByRole('heading', { name: 'Edit story', exact: true }).waitFor();
  assert.equal(await author.getByLabel('Title', { exact: true }).inputValue(), 'Desert night sky');
  await author.getByLabel('Title', { exact: true }).fill('Desert night skies');
  await author.getByRole('button', { name: 'Save as draft', exact: true }).click();
  await author.waitForURL(`${webOrigin}/posts/${desertId}`);
  await author.getByRole('heading', { name: 'Desert night skies', exact: true }).waitFor();
  await author.getByText('Draft: only you can see this story.', { exact: true }).waitFor();
  console.log('Browser smoke: the author edits and unpublishes the story');
  await author.getByRole('link', { name: 'My stories', exact: true }).click();
  await author.waitForURL(`${webOrigin}/posts/mine`);
  const card = author.locator('article', { has: author.getByRole('link', { name: 'Desert night skies', exact: true }) });
  await card.getByText('Draft', { exact: true }).waitFor();
  await card.getByRole('button', { name: 'Delete story', exact: true }).click();
  await card.getByRole('button', { name: 'Cancel', exact: true }).click();
  await card.getByRole('button', { name: 'Delete story', exact: true }).click();
  await card.getByRole('button', { name: 'Delete permanently', exact: true }).click();
  await author.getByRole('link', { name: 'Desert night skies', exact: true }).waitFor({ state: 'detached' });
  await author.goto(`${webOrigin}/posts/${desertId}`);
  await author.getByRole('heading', { name: 'Post not found', exact: true }).waitFor();
  console.log('Browser smoke: My stories shows the draft, and deleting needs a confirmation');
  await author.setViewportSize({ width: 390, height: 844 });
  for (const path of ['/posts/new', '/posts/mine']) {
    await author.goto(`${webOrigin}${path}`);
    await author.getByRole('heading', { name: path.endsWith('new') ? 'Write a story' : 'My stories', exact: true }).waitFor();
    assert.ok(await author.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), path);
  }
  console.log('Browser smoke: the story form and My stories fit a phone');

  // BLG-05/06/07, GEN-09: a reader likes, comments on and reports a story; guests and drafts get no controls.
  await guest.setViewportSize({ width: 1280, height: 900 });
  await guest.goto(`${webOrigin}/posts/${nileId}`);
  await guest.getByText('Sign in to like, comment or report', { exact: false }).waitFor();
  assert.equal(await guest.getByText('Sign in to like, comment or report', { exact: false }).getByRole('link', { name: 'Sign in', exact: true }).getAttribute('href'), '/account?returnTo=' + encodeURIComponent(`/posts/${nileId}`));
  assert.equal(await guest.getByRole('button', { name: 'Like', exact: true }).count(), 0);
  assert.equal(await guest.getByRole('button', { name: 'Post comment', exact: true }).count(), 0);
  await author.setViewportSize({ width: 1280, height: 900 });
  await author.goto(`${webOrigin}/posts/${draftId}`);
  await author.getByRole('heading', { name: 'Secret plans', exact: true }).waitFor();
  assert.equal(await author.getByRole('button', { name: 'Like', exact: true }).count(), 0);
  assert.equal(await author.getByRole('button', { name: 'Post comment', exact: true }).count(), 0);
  console.log('Browser smoke: guests and drafts show counts without interaction controls');
  const readerRegistration = await fetch(`${apiOrigin}/api/auth/register`, { method: 'POST', headers: apiHeaders, body: JSON.stringify({ name: 'Reader Rana', email: 'reader@example.com', password: 'Reader12345', consent: true }) });
  assert.equal(readerRegistration.status, 201);
  const readerLogin = await fetch(`${apiOrigin}/api/auth/login`, { method: 'POST', headers: apiHeaders, body: JSON.stringify({ email: 'reader@example.com', password: 'Reader12345' }) });
  const readerCookie = readerLogin.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  const busyId = await createStory('Busy thread', ['egypt'], 'Published');
  for (let index = 1; index <= 12; index += 1) {
    const created = await fetch(`${apiOrigin}/api/posts/${busyId}/comments`, {
      method: 'POST', headers: { ...apiHeaders, Cookie: readerCookie, 'Idempotency-Key': `busy-${index}` }, body: JSON.stringify({ body: `Thread comment ${String(index).padStart(2, '0')}` }),
    });
    assert.equal(created.status, 201);
  }
  const reader = await (await browser.newContext()).newPage();
  await reader.goto(`${webOrigin}/account`);
  await reader.locator('#login-email').fill('reader@example.com');
  await reader.locator('#login-password').fill('Reader12345');
  await reader.getByRole('button', { name: 'Sign in', exact: true }).click();
  await reader.getByRole('heading', { level: 1, name: 'Reader Rana', exact: true }).waitFor();
  await reader.goto(`${webOrigin}/posts/${nileId}`);
  const likeButton = reader.getByRole('button', { name: 'Like', exact: true });
  await likeButton.click();
  await reader.locator('[aria-pressed="true"]', { hasText: 'Like' }).waitFor();
  await reader.getByText('1 like', { exact: true }).waitFor();
  await likeButton.click();
  await reader.locator('[aria-pressed="false"]', { hasText: 'Like' }).waitFor();
  await reader.getByText('0 likes', { exact: true }).waitFor();
  console.log('Browser smoke: the reader likes and unlikes a story');
  await reader.getByRole('button', { name: 'Post comment', exact: true }).click();
  await reader.locator('#comment-body-error').waitFor();
  await reader.getByLabel('Your comment', { exact: true }).fill('What a sunrise!');
  await reader.getByRole('button', { name: 'Post comment', exact: true }).click();
  const ownComment = reader.locator('li', { hasText: 'What a sunrise!' });
  await ownComment.waitFor();
  assert.equal(await reader.getByLabel('Your comment', { exact: true }).inputValue(), '');
  await ownComment.getByRole('button', { name: 'Edit comment', exact: true }).click();
  await reader.getByLabel('Edit your comment', { exact: true }).fill('What a sunrise over Luxor!');
  await reader.getByRole('button', { name: 'Save comment', exact: true }).click();
  const editedComment = reader.locator('li', { hasText: 'What a sunrise over Luxor!' });
  await editedComment.waitFor();
  await editedComment.getByRole('button', { name: 'Delete comment', exact: true }).click();
  await editedComment.getByRole('button', { name: 'Delete permanently', exact: true }).click();
  await editedComment.waitFor({ state: 'detached' });
  console.log('Browser smoke: the reader comments, edits and deletes the own comment');
  await reader.getByRole('button', { name: 'Report story', exact: true }).click();
  await reader.getByLabel('Reason', { exact: true }).fill('Copied from another site');
  await reader.getByRole('button', { name: 'Send report', exact: true }).click();
  await reader.getByText('Reported. Thank you.', { exact: true }).waitFor();
  await reader.reload();
  await reader.getByRole('button', { name: 'Report story', exact: true }).click();
  await reader.getByLabel('Reason', { exact: true }).fill('Copied from another site');
  await reader.getByRole('button', { name: 'Send report', exact: true }).click();
  await reader.getByText('You already reported this.', { exact: true }).waitFor();
  console.log('Browser smoke: the reader reports a story once');
  await reader.goto(`${webOrigin}/posts/${busyId}`);
  const threadBodies = reader.locator('.comment-list > li .comment-body');
  const commentPages = reader.getByRole('navigation', { name: 'Comments pages' });
  const threadFirst = Array.from({ length: 10 }, (_, i) => 'Thread comment ' + String(i + 1).padStart(2, '0'));
  await expect(threadBodies).toHaveText(threadFirst);
  await expect(commentPages.getByRole('status')).toHaveText(/Page 1 of 2/);
  await expect(reader.locator('.comment-list > li')).toHaveCount(10);
  const threadSecondResponse = reader.waitForResponse(response => {
    const url = new URL(response.url());
    return url.origin === webOrigin && url.pathname === '/api/posts/' + busyId + '/comments' &&
      url.searchParams.get('page') === '2' && response.request().method() === 'GET';
  });
  await commentPages.getByRole('button', { name: 'Next', exact: true }).click();
  const threadSecond = await threadSecondResponse;
  assert.equal(threadSecond.status(), 200);
  const threadSecondBody = await threadSecond.json();
  assert.equal(threadSecondBody.page, 2);
  assert.equal(threadSecondBody.pageSize, 10);
  assert.equal(threadSecondBody.total, 12);
  assert.deepEqual(threadSecondBody.items.map(item => item.body), ['Thread comment 11', 'Thread comment 12']);
  await expect(commentPages.getByRole('status')).toHaveText(/Page 2 of 2/);
  await expect(threadBodies).toHaveText(['Thread comment 11', 'Thread comment 12']);
  await expect(reader.locator('.comment-list > li')).toHaveCount(2);
  await expect(commentPages.getByRole('button', { name: 'Next', exact: true })).toBeDisabled();
  await commentPages.getByRole('button', { name: 'Previous', exact: true }).click();
  await expect(commentPages.getByRole('status')).toHaveText(/Page 1 of 2/);
  await expect(threadBodies).toHaveText(threadFirst);
  await expect(reader.locator('.comment-list > li')).toHaveCount(10);
  const othersComment = await (await browser.newContext()).newPage();
  await othersComment.goto(`${webOrigin}/account`);
  await othersComment.locator('#login-email').fill('story@example.com');
  await othersComment.locator('#login-password').fill('Story12345');
  await othersComment.getByRole('button', { name: 'Sign in', exact: true }).click();
  await othersComment.getByRole('heading', { level: 1, name: 'Story Author', exact: true }).waitFor();
  await othersComment.goto(`${webOrigin}/posts/${busyId}`);
  const firstThread = othersComment.locator('li', { hasText: 'Thread comment 01' });
  assert.equal(await firstThread.getByRole('button', { name: 'Edit comment', exact: true }).count(), 0);
  await firstThread.getByRole('button', { name: 'Report comment', exact: true }).click();
  await othersComment.getByLabel('Reason', { exact: true }).fill('Off topic');
  await othersComment.getByRole('button', { name: 'Send report', exact: true }).click();
  await othersComment.getByText('Reported. Thank you.', { exact: true }).waitFor();
  console.log('Browser smoke: ten-row comment pages show later comments, and other users\' comments can be reported but not edited');
  await reader.setViewportSize({ width: 390, height: 844 });
  await reader.goto(`${webOrigin}/posts/${busyId}`);
  await reader.getByRole('button', { name: 'Post comment', exact: true }).waitFor();
  assert.ok(await reader.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  console.log('Browser smoke: the post page with interactions fits a phone');
  // GEN-09/10: an administrator works the report queue, dismisses, hides and deletes; travellers are kept out.
  await reader.setViewportSize({ width: 1280, height: 900 });
  await reader.goto(`${webOrigin}/admin/moderation`);
  await reader.getByRole('heading', { name: 'Administrators only', exact: true }).waitFor();
  execFileSync(process.execPath, [resolve('apps/api/dist/setup/seed-admin.js')], { cwd: runtimeDirectory, env: { ...env, ADMIN_EMAIL: 'admin@example.com', ADMIN_PASSWORD: 'Admin12345' }, stdio: 'ignore' });
  const secondReport = await fetch(`${apiOrigin}/api/reports`, {
    method: 'POST', headers: { ...apiHeaders, Cookie: storyCookie, 'Idempotency-Key': 'browser-second-report' }, body: JSON.stringify({ targetKind: 'Post', targetId: nileId, reason: 'Second look' }),
  });
  assert.equal(secondReport.status, 201);
  const moderator = await (await browser.newContext()).newPage();
  await moderator.goto(`${webOrigin}/account`);
  await moderator.locator('#login-email').fill('admin@example.com');
  await moderator.locator('#login-password').fill('Admin12345');
  await moderator.getByRole('button', { name: 'Sign in', exact: true }).click();
  await moderator.waitForURL(`${webOrigin}/admin`);
  const adminMe = await moderator.request.get(`${webOrigin}/api/auth/me`);
  assert.equal(adminMe.status(), 200);
  assert.equal((await adminMe.json()).role, 'Administrator');
  // GEN-01: real account-status notices give the navigation an unread count that follows mark-as-read, on desktop and in the phone menu.
  const adminCookie = (await moderator.context().cookies()).map(cookie => `${cookie.name}=${cookie.value}`).join('; ');
  const badgeRegistration = await fetch(`${apiOrigin}/api/auth/register`, { method: 'POST', headers: apiHeaders, body: JSON.stringify({ name: 'Badge Reader', email: 'badge@example.com', password: 'Badge12345', consent: true }) });
  assert.equal(badgeRegistration.status, 201);
  const badgeReaderId = (await badgeRegistration.json()).id;
  for (const [index, action] of [[1, 'suspend'], [2, 'reactivate']]) {
    const changed = await fetch(`${apiOrigin}/api/admin/accounts/${badgeReaderId}/${action}`, { method: 'PATCH', headers: { ...apiHeaders, Cookie: adminCookie }, body: JSON.stringify({ confirmed: true, reason: `Badge check ${index}` }) });
    assert.equal(changed.status, 200, `${action} for the badge check`);
  }
  const badgeReader = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  await badgeReader.goto(`${webOrigin}/account`);
  await badgeReader.locator('#login-email').fill('badge@example.com');
  await badgeReader.locator('#login-password').fill('Badge12345');
  await badgeReader.getByRole('button', { name: 'Sign in', exact: true }).click();
  await badgeReader.getByRole('heading', { level: 1, name: 'Badge Reader', exact: true }).waitFor();
  const updatesLink = badgeReader.getByRole('navigation', { name: 'Account' }).getByRole('link', { name: /^Updates/ });
  await expect(updatesLink).toHaveAccessibleName('Updates, 2 unread');
  await expect(updatesLink.locator('.aero-unread-count')).toHaveText('2');
  await badgeReader.goto(`${webOrigin}/notifications`);
  await badgeReader.locator('.aero-notification-row').first().getByRole('button', { name: 'Mark as read' }).click();
  await expect(badgeReader.getByRole('status').filter({ hasText: 'unread' })).toHaveText('1 unread');
  await expect(updatesLink).toHaveAccessibleName('Updates, 1 unread');
  await badgeReader.setViewportSize({ width: 390, height: 844 });
  await badgeReader.locator('.aero-menu-toggle').click();
  await expect(badgeReader.locator('.aero-menu-toggle')).toHaveAttribute('aria-expanded', 'true');
  await expect(updatesLink).toBeVisible();
  await expect(updatesLink.locator('.aero-unread-count')).toHaveText('1');
  await badgeReader.context().close();
  console.log('GEN-01 navigation unread count passed: real notices show 2, a mark-as-read lowers it to 1 without reload, and the phone menu shows the same count');
  await moderator.goto(`${webOrigin}/admin/moderation`);
  await moderator.getByRole('heading', { name: 'Moderation', exact: true }).waitFor();
  const queue = moderator.locator('.report-queue li');
  await queue.first().waitFor();
  assert.deepEqual(await queue.evaluateAll(items => items.map(item => item.querySelector('.report-reason')?.textContent)), ['Copied from another site', 'Off topic', 'Second look']);
  console.log('Browser smoke: travellers are kept out and the admin sees open reports oldest first');
  await queue.filter({ hasText: 'Copied from another site' }).getByRole('link', { name: 'Review', exact: true }).click();
  await moderator.waitForURL(`${webOrigin}/admin/moderation/Post/${nileId}`);
  await moderator.getByRole('heading', { name: 'Post evidence', exact: true }).waitFor();
  await moderator.getByText('Story of Nile sunrise.', { exact: false }).waitFor();
  const copied = moderator.locator('.evidence-report', { hasText: 'Copied from another site' });
  await copied.getByLabel('Resolution reason', { exact: true }).fill('Original photos');
  await copied.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await copied.getByText('Resolved: Dismissed', { exact: true }).waitFor();
  const secondLook = moderator.locator('.evidence-report', { hasText: 'Second look' });
  await secondLook.getByLabel('Resolution reason', { exact: true }).fill('Offensive');
  await secondLook.getByRole('button', { name: 'Hide content', exact: true }).click();
  await secondLook.getByRole('button', { name: 'Yes, hide content', exact: true }).click();
  await secondLook.getByText('Resolved: Hidden', { exact: true }).waitFor();
  await moderator.locator('.status-badge', { hasText: 'Hidden' }).first().waitFor();
  await guest.goto(`${webOrigin}/posts/${nileId}`);
  await guest.getByRole('heading', { name: 'Post not found', exact: true }).waitFor();
  console.log('Browser smoke: the admin dismisses one report and hides the post through another');
  await moderator.goto(`${webOrigin}/admin/moderation`);
  await moderator.getByRole('button', { name: 'Resolved', exact: true }).click();
  await moderator.locator('.report-queue li', { hasText: 'Second look' }).waitFor();
  await moderator.getByRole('button', { name: 'Open', exact: true }).click();
  await moderator.locator('.report-queue li', { hasText: 'Off topic' }).getByRole('link', { name: 'Review', exact: true }).click();
  await moderator.waitForURL(/\/admin\/moderation\/Comment\/[0-9a-f]{24}$/);
  await moderator.getByRole('heading', { name: 'Comment evidence', exact: true }).waitFor();
  await moderator.getByText('Thread comment 01', { exact: true }).waitFor();
  await moderator.locator('.content-actions').getByLabel('Reason', { exact: true }).fill('Spam thread');
  await moderator.getByRole('button', { name: 'Delete permanently', exact: true }).click();
  await moderator.getByRole('button', { name: 'Yes, delete permanently', exact: true }).click();
  await moderator.waitForURL(`${webOrigin}/admin/moderation`);
  await moderator.getByText('Deleted. Its reports were resolved.', { exact: true }).waitFor();
  await guest.goto(`${webOrigin}/posts/${busyId}`);
  await guest.getByText('Thread comment 02', { exact: true }).waitFor();
  assert.equal(await guest.getByText('Thread comment 01', { exact: true }).count(), 0);
  console.log('Browser smoke: the admin deletes a comment directly and returns to the queue');
  await moderator.setViewportSize({ width: 390, height: 844 });
  await moderator.goto(`${webOrigin}/admin/moderation`);
  await moderator.getByRole('heading', { name: 'Moderation', exact: true }).waitFor();
  assert.ok(await moderator.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await moderator.goto(`${webOrigin}/admin/moderation/Post/${nileId}`);
  await moderator.getByRole('heading', { name: 'Post evidence', exact: true }).waitFor();
  assert.ok(await moderator.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  console.log('Browser smoke: the moderation queue and evidence page fit a phone');
  // WEB-01 (Community screens): keyboard-only use keeps focus visible and sensible, and the screens fit a tablet.
  const isFocused = locator => locator.evaluate(element => element === document.activeElement);
  const keys = await (await browser.newContext()).newPage();
  await keys.goto(`${webOrigin}/posts`);
  await keys.getByRole('heading', { name: 'Travel stories.', exact: true }).waitFor();
  await keys.keyboard.press('Tab');
  assert.equal(await keys.evaluate(() => document.activeElement?.textContent), 'Skip to content');
  await keys.keyboard.press('Enter');
  assert.equal(await keys.evaluate(() => document.activeElement?.id), 'main');
  await keys.getByRole('searchbox', { name: 'Search stories' }).focus();
  await keys.keyboard.type('alps');
  await keys.keyboard.press('Enter');
  await keys.getByRole('link', { name: 'Alps hike', exact: true }).waitFor();
  await keys.getByRole('link', { name: 'Busy thread', exact: true }).waitFor({ state: 'detached' });
  console.log('Browser smoke: the skip link moves focus to the content and search works from the keyboard');
  const keyboardId = await createStory('Keyboard trip', ['egypt'], 'Published');
  await reader.setViewportSize({ width: 1280, height: 900 });
  await reader.goto(`${webOrigin}/posts/${keyboardId}`);
  const likeKey = reader.getByRole('button', { name: 'Like', exact: true });
  await likeKey.focus();
  await reader.keyboard.press('Space');
  await reader.locator('[aria-pressed="true"]', { hasText: 'Like' }).waitFor();
  assert.ok(await isFocused(likeKey), 'focus stays on the Like button after liking');
  await reader.keyboard.press('Space');
  await reader.locator('[aria-pressed="false"]', { hasText: 'Like' }).waitFor();
  assert.ok(await isFocused(likeKey), 'focus stays on the Like button after unliking');
  await reader.getByRole('button', { name: 'Report story', exact: true }).focus();
  await reader.keyboard.press('Enter');
  assert.ok(await isFocused(reader.getByLabel('Reason', { exact: true })), 'the reason field receives focus');
  await reader.keyboard.type('Keyboard report');
  await reader.keyboard.press('Tab');
  await reader.keyboard.press('Enter');
  const reported = reader.getByText('Reported. Thank you.', { exact: true });
  await reported.waitFor();
  assert.ok(await isFocused(reported), 'the report confirmation receives focus');
  console.log('Browser smoke: liking and reporting keep focus where the reader is');
  await reader.getByLabel('Your comment', { exact: true }).focus();
  await reader.keyboard.type('Typed with keys');
  await reader.keyboard.press('Tab');
  await reader.keyboard.press('Enter');
  const typed = reader.locator('li', { hasText: 'Typed with keys' });
  await typed.waitFor();
  await typed.getByRole('button', { name: 'Edit comment', exact: true }).focus();
  await reader.keyboard.press('Enter');
  assert.ok(await isFocused(reader.getByLabel('Edit your comment', { exact: true })), 'the edit field receives focus');
  await typed.getByRole('button', { name: 'Cancel', exact: true }).focus();
  await reader.keyboard.press('Enter');
  assert.ok(await isFocused(typed.getByRole('button', { name: 'Edit comment', exact: true })), 'focus returns to Edit comment after cancelling');
  await typed.getByRole('button', { name: 'Delete comment', exact: true }).focus();
  await reader.keyboard.press('Enter');
  assert.ok(await isFocused(typed.getByRole('button', { name: 'Delete permanently', exact: true })), 'the confirmation button receives focus');
  await reader.keyboard.press('Tab');
  await reader.keyboard.press('Enter');
  assert.ok(await isFocused(typed.getByRole('button', { name: 'Delete comment', exact: true })), 'focus returns to Delete comment after cancelling');
  await reader.keyboard.press('Enter');
  await reader.keyboard.press('Enter');
  await typed.waitFor({ state: 'detached' });
  assert.ok(await isFocused(reader.getByRole('heading', { name: 'Comments', exact: true })), 'focus moves to the Comments heading after deleting');
  console.log('Browser smoke: comment edit and delete move focus to the right place and back');
  await othersComment.setViewportSize({ width: 1280, height: 900 });
  await othersComment.goto(`${webOrigin}/posts/mine`);
  const keyboardCard = othersComment.locator('article', { has: othersComment.getByRole('link', { name: 'Keyboard trip', exact: true }) });
  await keyboardCard.getByRole('button', { name: 'Delete story', exact: true }).focus();
  await othersComment.keyboard.press('Enter');
  const deleteDialog = keyboardCard.getByRole('dialog', { name: 'Delete story?' });
  assert.ok(await isFocused(deleteDialog.getByRole('button', { name: 'Cancel', exact: true })), 'the safer cancellation control receives focus');
  await othersComment.keyboard.press('Enter');
  assert.ok(await isFocused(keyboardCard.getByRole('button', { name: 'Delete story', exact: true })), 'focus returns to Delete story after cancelling');
  await moderator.setViewportSize({ width: 1280, height: 900 });
  await moderator.goto(`${webOrigin}/admin/moderation/Post/${keyboardId}`);
  await moderator.getByRole('heading', { name: 'Post evidence', exact: true }).waitFor();
  await moderator.locator('.content-actions').getByRole('button', { name: 'Hide', exact: true }).focus();
  await moderator.keyboard.press('Enter');
  assert.ok(await isFocused(moderator.getByRole('button', { name: 'Yes, hide', exact: true })), 'the moderation confirmation button receives focus');
  await moderator.keyboard.press('Tab');
  await moderator.keyboard.press('Enter');
  assert.ok(await isFocused(moderator.locator('.content-actions').getByRole('button', { name: 'Hide', exact: true })), 'focus returns to Hide after cancelling');
  console.log('Browser smoke: story and moderation confirmations move focus in and back out');
  for (const [view, path, ready] of [[keys, '/posts', 'Travel stories.'], [reader, `/posts/${keyboardId}`, 'Keyboard trip'], [othersComment, '/posts/mine', 'My stories'], [moderator, '/admin/moderation', 'Moderation']]) {
    await view.setViewportSize({ width: 768, height: 1024 });
    await view.goto(`${webOrigin}${path}`);
    await view.getByRole('heading', { name: ready, exact: true }).waitFor();
    assert.ok(await view.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${path} fits a tablet`);
  }
  console.log('Browser smoke: the feed, post page, My stories and moderation queue fit a tablet');

  // Regressions found when integrating the Community stack with the accepted backend.
  const regressions = [];
  async function verifyRegression(name, run) {
    try { await run(); console.log(`Browser regression passed: ${name}`); }
    catch (error) { regressions.push(new Error(name, { cause: error })); console.error(`Browser regression failed: ${name}: ${error.message}`); }
  }
  await verifyRegression('comment deletion preserves offset pagination', async () => {
    const postId = await createStory('Comment pagination regression', [], 'Published');
    const seeded = [];
    for (let index = 1; index <= 11; index += 1) {
      const response = await fetch(`${apiOrigin}/api/posts/${postId}/comments`, { method: 'POST', headers: { ...apiHeaders, Cookie: readerCookie, 'Idempotency-Key': `pagination-${index}` }, body: JSON.stringify({ body: `Pagination comment ${index}` }) });
      assert.equal(response.status, 201);
      seeded.push(await response.json());
    }
    const endpoint = '/api/posts/' + postId + '/comments';
    function waitCommentPage(pageNumber) {
      return reader.waitForResponse(response => {
        const url = new URL(response.url());
        return url.origin === webOrigin && url.pathname === endpoint &&
          url.searchParams.get('page') === String(pageNumber) && response.request().method() === 'GET';
      });
    }
    async function assertCommentPage(response, pageNumber, total, expected) {
      assert.equal(response.status(), 200);
      const body = await response.json();
      assert.equal(body.page, pageNumber);
      assert.equal(body.pageSize, 10);
      assert.equal(body.total, total);
      assert.equal(body.items.length, expected.length);
      assert.deepEqual(body.items.map(item => item.id), expected.map(item => item.id));
      assert.deepEqual(body.items.map(item => item.body), expected.map(item => item.body));
    }
    await reader.goto(`${webOrigin}/posts/${postId}`);
    const rows = reader.locator('.comment-list > li.comment');
    const bodies = rows.locator('.comment-body');
    const pages = reader.getByRole('navigation', { name: 'Comments pages' });
    await expect(bodies).toHaveText(seeded.slice(0, 10).map(item => item.body));
    await expect(rows).toHaveCount(10);
    await expect(pages.getByRole('status')).toHaveText(/Page 1 of 2/);
    const comment = rows.filter({ has: reader.locator('.comment-body').filter({ hasText: /^Pagination comment 1$/ }) });
    await comment.getByRole('button', { name: 'Delete comment', exact: true }).click();
    const deleteFirst = reader.waitForResponse(response => response.url() === webOrigin + '/api/comments/' + seeded[0].id && response.request().method() === 'DELETE');
    const refillFirst = waitCommentPage(1);
    await comment.getByRole('button', { name: 'Delete permanently', exact: true }).click();
    assert.ok((await deleteFirst).ok());
    const retained = seeded.slice(1);
    await assertCommentPage(await refillFirst, 1, 10, retained);
    await expect(comment).toHaveCount(0);
    await expect(bodies).toHaveText(retained.map(item => item.body));
    await expect(rows).toHaveCount(10);
    await expect(pages).toHaveCount(0);
    // The eleventh comment must start another page; verify the actual create
    // response and page cardinality before checking the rendered comment rows.
    await reader.getByLabel('Your comment', { exact: true }).fill('Pagination comment final');
    const create = reader.waitForResponse(response => response.url() === webOrigin + endpoint && response.request().method() === 'POST');
    const nextPage = waitCommentPage(2);
    await reader.getByRole('button', { name: 'Post comment', exact: true }).click();
    const createdResponse = await create;
    assert.equal(createdResponse.status(), 201);
    const created = await createdResponse.json();
    assert.equal(created.body, 'Pagination comment final');
    assert.equal(created.postId, postId);
    assert.ok(!seeded.some(item => item.id === created.id));
    await assertCommentPage(await nextPage, 2, 11, [created]);
    await expect(pages.getByRole('status')).toHaveText(/Page 2 of 2/);
    await expect(bodies).toHaveText([created.body]);
    await expect(rows).toHaveCount(1);
    await expect(reader.getByLabel('Your comment', { exact: true })).toHaveValue('');
    await expect(pages.getByRole('button', { name: 'Next', exact: true })).toBeDisabled();
    // Deletion on the now-empty final page must fetch page two (empty) and
    // recover to the real first page, with the ten remaining IDs in order.
    const last = rows.filter({ has: reader.locator('.comment-body').filter({ hasText: /^Pagination comment final$/ }) });
    await last.getByRole('button', { name: 'Delete comment', exact: true }).click();
    const deleteLast = reader.waitForResponse(response => response.url() === webOrigin + '/api/comments/' + created.id && response.request().method() === 'DELETE');
    const emptyLast = waitCommentPage(2);
    const recoverFirst = waitCommentPage(1);
    await last.getByRole('button', { name: 'Delete permanently', exact: true }).click();
    assert.ok((await deleteLast).ok());
    await assertCommentPage(await emptyLast, 2, 10, []);
    await assertCommentPage(await recoverFirst, 1, 10, retained);
    await expect(last).toHaveCount(0);
    await expect(bodies).toHaveText(retained.map(item => item.body));
    await expect(rows).toHaveCount(10);
    await expect(pages).toHaveCount(0);
    console.log('GEN-05 comments: real API 10/1/0/10 page cardinalities and ordered IDs verified');
  });
  await verifyRegression('last story deletion returns to a valid page', async () => {
    const account = { name: 'Paging Author', email: 'paging@example.com', password: 'Paging12345', consent: true };
    assert.equal((await fetch(`${apiOrigin}/api/auth/register`, { method: 'POST', headers: apiHeaders, body: JSON.stringify(account) })).status, 201);
    const signedIn = await fetch(`${apiOrigin}/api/auth/login`, { method: 'POST', headers: apiHeaders, body: JSON.stringify({ email: account.email, password: account.password }) });
    const cookie = signedIn.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
    for (let index = 1; index <= 11; index += 1) {
      const response = await fetch(`${apiOrigin}/api/posts`, { method: 'POST', headers: { ...apiHeaders, Cookie: cookie, 'Idempotency-Key': `own-page-${index}` }, body: JSON.stringify({ title: `Paging story ${index}`, body: 'A paging fixture.', tags: [], publicationStatus: 'Draft' }) });
      assert.equal(response.status, 201);
    }
    const paging = await (await browser.newContext()).newPage();
    await paging.goto(`${webOrigin}/account`);
    await paging.locator('#login-email').fill(account.email); await paging.locator('#login-password').fill(account.password);
    await paging.getByRole('button', { name: 'Sign in', exact: true }).click();
    await paging.getByRole('heading', { level: 1, name: 'Paging Author', exact: true }).waitFor();
    await paging.goto(`${webOrigin}/posts/mine`);
    await paging.getByRole('button', { name: 'Next', exact: true }).click();
    await paging.getByText('11 stories · Page 2 of 2', { exact: true }).waitFor();
    await paging.getByRole('button', { name: 'Delete story', exact: true }).click();
    await paging.getByRole('button', { name: 'Delete permanently', exact: true }).click();
    await paging.getByText('10 stories · Page 1 of 1', { exact: true }).waitFor({ timeout: 5000 });
    assert.equal(await paging.locator('.post-card').count(), 10);
    await paging.close();
  });
  await verifyRegression('reports survive author deletion and can be dismissed', async () => {
    const postId = await createStory('Deleted report regression', [], 'Published');
    const report = await fetch(`${apiOrigin}/api/reports`, { method: 'POST', headers: { ...apiHeaders, Cookie: readerCookie, 'Idempotency-Key': 'deleted-target-report' }, body: JSON.stringify({ targetKind: 'Post', targetId: postId, reason: 'Report before author deletion' }) });
    assert.equal(report.status, 201);
    assert.equal((await fetch(`${apiOrigin}/api/posts/${postId}`, { method: 'DELETE', headers: { ...apiHeaders, Cookie: storyCookie }, body: JSON.stringify({ confirmed: true }) })).status, 204);
    await moderator.goto(`${webOrigin}/admin/moderation/Post/${postId}`);
    const preserved = moderator.locator('.evidence-report', { hasText: 'Report before author deletion' });
    await preserved.getByLabel('Resolution reason', { exact: true }).fill('Content was removed by its author', { timeout: 5000 });
    await preserved.getByRole('button', { name: 'Dismiss', exact: true }).click();
    await preserved.getByText('Resolved: Dismissed', { exact: true }).waitFor();
    assert.equal(await preserved.getByRole('button', { name: 'Hide content', exact: true }).count(), 0);
  });
  await verifyRegression('images display in public posts and moderation evidence', async () => {
    const postId = await createStory('Image regression', [], 'Published');
    const image = await sharp({ create: { width: 12, height: 8, channels: 3, background: '#236d66' } }).png().toBuffer();
    const form = new FormData(); form.set('file', new Blob([image], { type: 'image/png' }), 'story.png');
    const uploaded = await fetch(`${apiOrigin}/api/posts/${postId}/images`, { method: 'POST', headers: { Origin: webOrigin, Cookie: storyCookie }, body: form });
    assert.equal(uploaded.status, 201);
    for (const [view, path] of [[guest, `/posts/${postId}`], [moderator, `/admin/moderation/Post/${postId}`]]) {
      await view.goto(`${webOrigin}${path}`);
      const shown = view.locator('main img');
      await shown.waitFor({ timeout: 5000 });
      await shown.evaluate(element => element.decode());
      assert.ok(await shown.evaluate(element => element.naturalWidth > 0));
    }
  });
  await verifyRegression('itinerary and review moderation use current owning-domain operations', async () => {
    const cities = await (await fetch(`${apiOrigin}/api/reference/cities`)).json(); const city = cities.items[0];
    const post = (path, body) => fetch(`${apiOrigin}/api${path}`, { method: 'POST', headers: { ...apiHeaders, Cookie: storyCookie, 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify(body) });
    const createdTrip = await post('/itineraries', { title: 'Browser moderation trip', countryCodes: [city.countryCode], startDate: '2030-04-01' }); assert.equal(createdTrip.status, 201);
    const trip = await createdTrip.json();
    const createdDay = await post(`/itineraries/${trip.id}/days`, { cityId: city.id }); assert.equal(createdDay.status, 201);
    const day = await createdDay.json();
    assert.equal((await post(`/itineraries/${trip.id}/days/${day.id}/activities`, { name: 'Museum', description: 'Museum visit' })).status, 201);
    assert.equal((await fetch(`${apiOrigin}/api/itineraries/${trip.id}`, { method: 'PATCH', headers: { ...apiHeaders, Cookie: storyCookie }, body: JSON.stringify({ visibility: 'Public' }) })).status, 200);
    const report = await fetch(`${apiOrigin}/api/reports`, { method: 'POST', headers: { ...apiHeaders, Cookie: readerCookie, 'Idempotency-Key': 'trip-moderation-report' }, body: JSON.stringify({ targetKind: 'Itinerary', targetId: trip.id, reason: 'Browser trip report' }) }); assert.equal(report.status, 201);
    await moderator.goto(`${webOrigin}/admin/moderation/Itinerary/${trip.id}`);
    await moderator.getByRole('heading', { name: 'Itinerary evidence', exact: true }).waitFor({ timeout: 5000 });
    const tripReport = moderator.locator('.evidence-report', { hasText: 'Browser trip report' });
    await tripReport.getByLabel('Resolution reason', { exact: true }).fill('Hide reported itinerary');
    await tripReport.getByRole('button', { name: 'Hide content', exact: true }).click();
    await tripReport.getByRole('button', { name: 'Yes, hide content', exact: true }).click();
    await tripReport.getByText('Resolved: Hidden', { exact: true }).waitFor();
    // A synthetic completed-stay review isolates the moderation UI from the unrelated booking/payment flow.
    const authorRecord = await connection.collection('users').findOne({ emailNormalized: 'story@example.com' });
    const reviewId = new mongoose.Types.ObjectId(); const now = new Date();
    await connection.collection('reviews').insertOne({ _id: reviewId, hotelBookingId: new mongoose.Types.ObjectId(), hotelId: new mongoose.Types.ObjectId(), authorId: authorRecord._id, rating: 4, body: 'Review moderation fixture', moderationState: 'Visible', deletedAt: null, reply: null, createdAt: now, updatedAt: now });
    await moderator.goto(`${webOrigin}/admin/moderation`);
    await moderator.getByText('Open content by ID', { exact: true }).click();
    await moderator.getByLabel('Content type', { exact: true }).selectOption('Review');
    await moderator.getByLabel('Content ID', { exact: true }).fill(reviewId.toHexString());
    await moderator.getByRole('button', { name: 'Open evidence', exact: true }).click();
    await moderator.getByRole('heading', { name: 'Review evidence', exact: true }).waitFor();
    await moderator.getByText('Review moderation fixture', { exact: true }).waitFor();
    await moderator.getByText('No reports. You can still moderate this content directly.', { exact: true }).waitFor();
    await moderator.locator('.content-actions').getByLabel('Reason', { exact: true }).fill('Hide review fixture');
    await moderator.locator('.content-actions').getByRole('button', { name: 'Hide', exact: true }).click();
    await moderator.getByRole('button', { name: 'Yes, hide', exact: true }).click();
    await moderator.locator('.status-badge', { hasText: 'Hidden' }).first().waitFor();
  });
  if (regressions.length > 0) throw new AggregateError(regressions, 'Community integration regressions failed');

  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await page.goto(webOrigin);
  await page.locator('main#main.aero-home').waitFor({ timeout: 30_000 });
  await expect(page.locator('#main')).toHaveCount(1, { timeout: 30_000 });
  await expect(page.getByRole('main')).toHaveCount(1, { timeout: 30_000 });
  console.log('Homepage readiness: one main id and one accessible main landmark');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));

  // ACC-08 / GEN-02: password rejection, field association and recovery.
  const securityContext = await browser.newContext();

  try {
    const securityPage = await securityContext.newPage();
    await securityPage.goto(`${webOrigin}/account`);

    await securityPage.locator(
      'details.aero-account-register > summary'
    ).click();

    await securityPage.locator('#register-name').fill('Security Traveller');
    await securityPage.locator('#register-email').fill('security-test@example.com');
    await securityPage.locator('#register-password').fill('Security12345');
    await securityPage.locator('#register-consent').check();

    await securityPage.getByRole('button', {
      name: 'Register', exact: true
    }).click();

    await securityPage.getByText(
      'Account created for Security Traveller.'
    ).waitFor();

    await securityPage.locator('#login-email').fill('security-test@example.com');
    await securityPage.locator('#login-password').fill('Security12345');

    await securityPage.getByRole('button', {
      name: 'Sign in', exact: true
    }).click();

    await securityPage.getByRole('heading', {
      level: 1, name: 'Security Traveller', exact: true
    }).waitFor();

    const securityPanel = securityPage.locator('.aero-account-security');

    await securityPanel.locator('summary').filter({
      hasText: /^Change password$/
    }).click();

    const current = securityPanel.locator('input[name="currentPassword"]');
    const next = securityPanel.locator('input[name="newPassword"]');

    const submitPassword = securityPanel.getByRole('button', {
      name: 'Change password', exact: true
    });

    await current.fill('Incorrect12345');
    await next.fill('UpdatedSecurity12345');

    const [rejectedPassword] = await Promise.all([
      securityPage.waitForResponse(response =>
        response.url() === `${webOrigin}/api/auth/change-password` &&
        response.request().method() === 'PATCH'
      ),
      submitPassword.click()
    ]);

    assert.equal(rejectedPassword.status(), 401);
    const rejection = await rejectedPassword.json();
    assert.equal(rejection.code, 'INVALID_CREDENTIALS');

    await securityPanel.locator(
      'input[name="currentPassword"][aria-invalid="true"]'
    ).waitFor();

    const associated = await current.evaluate(input =>
      (input.getAttribute('aria-describedby') || '')
        .split(/\s+/)
        .map(id => document.getElementById(id))
        .filter(Boolean)
        .map(element => ({
          text: element.textContent,
          role: element.getAttribute('role')
        }))
    );

    assert.ok(associated.some(error =>
      error.text.includes('Current password is incorrect') &&
      error.role === 'alert'
    ));

    assert.equal(await current.inputValue(), 'Incorrect12345');
    assert.equal(await next.inputValue(), 'UpdatedSecurity12345');

    assert.equal(
      (await securityContext.request.get(
        `${webOrigin}/api/auth/me`
      )).status(),
      200
    );

    await current.fill('Security12345');
    assert.notEqual(await current.getAttribute('aria-invalid'), 'true');

    const [acceptedPassword] = await Promise.all([
      securityPage.waitForResponse(response =>
        response.url() === `${webOrigin}/api/auth/change-password` &&
        response.request().method() === 'PATCH'
      ),
      submitPassword.click()
    ]);

    assert.ok(acceptedPassword.ok());

    await securityPage.getByText(
      'Password changed. Sign in again with your new password.',
      { exact: true }
    ).waitFor();

    await securityPage.goto(`${webOrigin}/account`);

    await securityPage.locator('#login-email').fill('security-test@example.com');
    await securityPage.locator('#login-password').fill('UpdatedSecurity12345');

    await securityPage.getByRole('button', {
      name: 'Sign in', exact: true
    }).click();

    await securityPage.getByRole('heading', {
      level: 1, name: 'Security Traveller', exact: true
    }).waitFor();

    console.log(
      'GEN-02 password validation passed: rejection, inline feedback, ' +
      'retained inputs, session preservation and successful password change'
    );
  } finally {
    await securityContext.close();
  }



  {
    // HTL-01 / HTL-03 / GEN-02: hotel field validation
    const hotelPage = await moderator.context().newPage();
    const hotelName = 'GEN02 Validation Hotel';

    async function assertInline(control, expectedMessage) {
      await control.locator('xpath=self::*[@aria-invalid="true"]').waitFor();

      const associated = await control.evaluate(input =>
        (input.getAttribute('aria-describedby') || '')
          .split(/\s+/)
          .map(id => document.getElementById(id))
          .filter(Boolean)
          .map(element => ({
            text: element.textContent,
            role: element.getAttribute('role')
          }))
      );

      assert.ok(associated.some(error =>
        error.text.includes(expectedMessage) &&
        error.role === 'alert'
      ));
    }

    await hotelPage.goto(`${webOrigin}/hotels/create`);

    const name = hotelPage.locator('input[name="name"]');
    const address = hotelPage.locator('input[name="address"]');
    const city = hotelPage.locator('select[name="cityId"]');
    const country = hotelPage.locator('select[name="countryCode"]');
    const stars = hotelPage.locator('select[name="stars"]');

    await city.locator('option[value="cairo"]').waitFor({
      state: 'attached'
    });
    await country.locator('option[value="GB"]').waitFor({
      state: 'attached'
    });

    await name.fill(hotelName);
    await address.fill('10 Validation Street');
    await city.selectOption('cairo');
    await country.selectOption('GB');
    await stars.selectOption('4');

    await hotelPage.locator('textarea[name="description"]')
      .fill('Isolated browser validation fixture.');

    await hotelPage.locator('textarea[name="amenities"]')
      .fill('Wi-Fi');

    const createHotel = hotelPage.getByRole('button', {
      name: 'Create hotel', exact: true
    });

    const hotelEndpoint = `${webOrigin}/api/hotels`;

    const [invalidHotel] = await Promise.all([
      hotelPage.waitForResponse(response =>
        response.url() === hotelEndpoint &&
        response.request().method() === 'POST'
      ),
      createHotel.click()
    ]);

    assert.equal(invalidHotel.status(), 400);

    const invalidHotelBody = await invalidHotel.json();
    const countryError = invalidHotelBody.fieldErrors.find(
      error => error.field === 'countryCode'
    );

    assert.ok(countryError?.message);
    await assertInline(country, countryError.message);

    assert.equal(await name.inputValue(), hotelName);
    assert.equal(await address.inputValue(), '10 Validation Street');
    assert.equal(await city.inputValue(), 'cairo');
    assert.equal(await country.inputValue(), 'GB');
    assert.equal(await stars.inputValue(), '4');

    await country.selectOption('EG');

    const [validHotel] = await Promise.all([
      hotelPage.waitForResponse(response =>
        response.url() === hotelEndpoint &&
        response.request().method() === 'POST'
      ),
      createHotel.click()
    ]);

    assert.equal(validHotel.status(), 201);
    const createdHotel = await validHotel.json();

    assert.ok(createdHotel.id);
    assert.equal(createdHotel.countryCode, 'EG');
    assert.equal(createdHotel.cityId, 'cairo');

    console.log(
      'GEN-02 hotel profile validation passed: ' +
      'country mismatch, inline feedback, retention and recovery'
    );

    // Create a scoped moderator through the real owning API.
    const moderatorEmail = 'gen02-hotel@example.com';

    const moderatorResponse = await hotelPage.request.post(
      `${webOrigin}/api/admin/moderators`,
      {
        headers: {
          Origin: webOrigin,
          'Idempotency-Key': 'gen02-hotel-moderator'
        },
        data: {
          name: 'GEN02 Hotel Moderator',
          email: moderatorEmail,
          role: 'HotelModerator',
          providerId: createdHotel.id,
          temporaryPassword: 'HotelTemporary12345'
        }
      }
    );

    assert.equal(moderatorResponse.status(), 201);

    const hotelContext = await browser.newContext();

    try {
      const roomPage = await hotelContext.newPage();

      await roomPage.goto(`${webOrigin}/account`);
      await roomPage.locator('#login-email').fill(moderatorEmail);
      await roomPage.locator('#login-password')
        .fill('HotelTemporary12345');

      await roomPage.getByRole('button', {
        name: 'Sign in', exact: true
      }).click();

      await roomPage.locator('input[name="currentPassword"]').fill(
        'HotelTemporary12345'
      );
      await roomPage.locator('input[name="newPassword"]').fill(
        'HotelUpdated12345'
      );

      await roomPage.getByRole('button', {
        name: 'Change password', exact: true
      }).click();

      await roomPage.getByText(
        'Password changed. Sign in again with your new password.',
        { exact: true }
      ).waitFor();

      await roomPage.goto(`${webOrigin}/account`);
      await roomPage.locator('#login-email').fill(moderatorEmail);
      await roomPage.locator('#login-password')
        .fill('HotelUpdated12345');

      await roomPage.getByRole('button', {
        name: 'Sign in', exact: true
      }).click();

      await roomPage.waitForURL(`${webOrigin}/hotels/manage`);

      const inventory = roomPage.locator('#room-inventory');
      await inventory.getByText('Add a room', {
        exact: true
      }).click();

      const roomForm = inventory.locator('form').filter({
        has: roomPage.getByRole('button', {
          name: 'Create room', exact: true
        })
      });

      const number = roomForm.locator('input[name="roomNumber"]');

      await number.fill('GEN02-101');
      await roomForm.locator('input[name="type"]').fill('Standard');
      await roomForm.locator('input[name="bedCount"]').fill('2');
      await roomForm.locator('input[name="maxOccupancy"]').fill('2');
      await roomForm.locator('input[name="price"]').fill('85');

      const createRoom = roomForm.getByRole('button', {
        name: 'Create room', exact: true
      });

      const roomEndpoint =
        `${webOrigin}/api/hotels/${createdHotel.id}/rooms`;

      async function submitRoom() {
        const [response] = await Promise.all([
          roomPage.waitForResponse(response =>
            response.url() === roomEndpoint &&
            response.request().method() === 'POST'
          ),
          createRoom.click()
        ]);

        return response;
      }

      const firstRoom = await submitRoom();
      assert.equal(firstRoom.status(), 201);

      await roomForm.getByText('Created room GEN02-101.', {
        exact: true
      }).waitFor();

      const duplicate = await submitRoom();
      assert.equal(duplicate.status(), 409);

      const duplicateBody = await duplicate.json();

      assert.equal(
        duplicateBody.code,
        'HOTEL_ROOM_NUMBER_TAKEN'
      );

      await assertInline(number, duplicateBody.message);

      assert.equal(await number.inputValue(), 'GEN02-101');
      assert.equal(
        await roomForm.locator('input[name="price"]').inputValue(),
        '85'
      );

      await number.fill('GEN02-102');

      const corrected = await submitRoom();
      assert.equal(corrected.status(), 201);

      const correctedRoom = await corrected.json();

      assert.equal(correctedRoom.roomNumber, 'GEN02-102');
      assert.equal(correctedRoom.nightlyPriceMinor, 8500);

      await roomForm.getByText('Created room GEN02-102.', {
        exact: true
      }).waitFor();

      console.log(
        'GEN-02 hotel room validation passed: duplicate rejection, ' +
        'inline feedback, retained inputs and successful recovery'
      );

      // GEN-02 consolidated: use the existing isolated hotel, administrator and traveller.
      // First visits to additional routes may compile on demand in Next.js dev.
      // Keep the normal load event and all functional assertion timeouts unchanged.
      const coldRouteNavigation = { timeout: 120_000 };
      const futureDate = days => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
      const stayStart = futureDate(10), stayEnd = futureDate(12);
      const rangeForm = inventory.locator('form').filter({
        has: roomPage.getByRole('button', { name: 'Add bookable dates', exact: true })
      });
      await inventory.locator('summary').filter({ hasText: /^Add bookable dates$/ }).click();
      await rangeForm.locator('input[name="start"]').fill(stayStart);
      const rangeEnd = rangeForm.locator('input[name="end"]');
      await rangeEnd.fill(futureDate(9));
      const addRange = rangeForm.getByRole('button', { name: 'Add bookable dates', exact: true });
      await addRange.click();
      await assertInline(rangeEnd, 'End date must be after start date.');
      assert.equal(await rangeForm.locator('input[name="start"]').inputValue(), stayStart);
      await rangeEnd.fill(stayEnd);
      const [rangeResponse] = await Promise.all([
        roomPage.waitForResponse(response => response.url() === roomEndpoint + '/' + correctedRoom.id + '/availability' && response.request().method() === 'POST'),
        addRange.click()
      ]);
      assert.ok(rangeResponse.ok());
      await rangeForm.getByText('Bookable range added.', { exact: true }).waitFor();

      await roomPage.getByText('Stay policies', { exact: true }).click();
      const policyForm = roomPage.locator('form').filter({
        has: roomPage.getByRole('button', { name: 'Save stay policies', exact: true })
      });
      await policyForm.locator('input[name="checkInTime"]').fill('14:00');
      await policyForm.locator('input[name="checkOutTime"]').fill('11:00');
      await policyForm.getByRole('button', { name: 'Add tier', exact: true }).click();
      await policyForm.getByRole('button', { name: 'Add tier', exact: true }).click();
      const tierInputs = policyForm.locator('input[type="number"]');
      await tierInputs.nth(0).fill('1');
      await tierInputs.nth(1).fill('100');
      await tierInputs.nth(2).fill('1');
      await tierInputs.nth(3).fill('50');
      const savePolicies = policyForm.getByRole('button', { name: 'Save stay policies', exact: true });
      await savePolicies.click();
      await assertInline(tierInputs.nth(2), 'Cancellation thresholds must be unique.');
      await tierInputs.nth(2).fill('9007199254740992');
      const [invalidPolicy] = await Promise.all([
        roomPage.waitForResponse(response => response.url() === hotelEndpoint + '/' + createdHotel.id + '/policies' && response.request().method() === 'PUT'),
        savePolicies.click()
      ]);
      assert.equal(invalidPolicy.status(), 400);
      const policyError = (await invalidPolicy.json()).fieldErrors.find(error => error.field === 'tiers.1.daysBefore');
      assert.ok(policyError?.message);
      await assertInline(tierInputs.nth(2), policyError.message);
      assert.notEqual(await tierInputs.nth(0).getAttribute('aria-invalid'), 'true');
      assert.equal(await tierInputs.nth(3).inputValue(), '50');
      await tierInputs.nth(2).fill('7');
      const [validPolicy] = await Promise.all([
        roomPage.waitForResponse(response => response.url() === hotelEndpoint + '/' + createdHotel.id + '/policies' && response.request().method() === 'PUT'),
        savePolicies.click()
      ]);
      assert.ok(validPolicy.ok());
      await policyForm.getByText(/Saved policy version/).waitFor();
      console.log('GEN-02 nested hotel validation passed: date ordering, exact tier association, backend rejection and recovery');

      // GEN-05: eleven editable rows; native and structured errors must reveal their original index.
      const tierPages = policyForm.getByRole('navigation', { name: 'Editable hotel cancellation tiers pages' });
      for (let i = 2; i < 11; i++) {
        await policyForm.getByRole('button', { name: 'Add tier', exact: true }).click();
        if (i < 10) await tierInputs.nth(i * 2).fill(String(20 + i));
        await tierInputs.nth(i * 2 + 1).fill('35');
      }
      await expect(tierPages.getByRole('status')).toHaveText(/Page 2 of 2/);
      await expect(policyForm.locator('input[type="number"]:visible')).toHaveCount(2);
      await tierPages.getByRole('button', { name: 'Previous', exact: true }).click();
      await expect(tierPages.getByRole('status')).toHaveText(/Page 1 of 2/);
      await expect(policyForm.locator('input[type="number"]:visible')).toHaveCount(20);
      await savePolicies.click();
      await expect(tierPages.getByRole('status')).toHaveText(/Page 2 of 2/);
      await expect(tierInputs.nth(20)).toBeVisible();
      await expect(tierInputs.nth(20)).toHaveValue('');
      assert.equal(await tierInputs.nth(20).evaluate(input => input.validity.valueMissing), true);
      await tierInputs.nth(20).fill('9007199254740992');
      await tierPages.getByRole('button', { name: 'Previous', exact: true }).click();
      await expect(tierPages.getByRole('status')).toHaveText(/Page 1 of 2/);
      await expect(tierInputs.nth(20)).toBeHidden();
      const [badLongPolicy] = await Promise.all([
        roomPage.waitForResponse(response => response.url() === hotelEndpoint + '/' + createdHotel.id + '/policies' && response.request().method() === 'PUT'),
        savePolicies.click()
      ]);
      assert.equal(badLongPolicy.status(), 400);
      const offPageError = (await badLongPolicy.json()).fieldErrors.find(error => error.field === 'tiers.10.daysBefore');
      assert.ok(offPageError?.message);
      await expect(tierPages.getByRole('status')).toHaveText(/Page 2 of 2/);
      await expect(tierInputs.nth(20)).toBeVisible();
      await assertInline(tierInputs.nth(20), offPageError.message);
      assert.equal(await tierInputs.nth(21).inputValue(), '35');
      await tierInputs.nth(20).fill('30');
      const [longPolicy] = await Promise.all([
        roomPage.waitForResponse(response => response.url() === hotelEndpoint + '/' + createdHotel.id + '/policies' && response.request().method() === 'PUT'),
        savePolicies.click()
      ]);
      assert.ok(longPolicy.ok());
      assert.equal(longPolicy.request().postDataJSON().tiers.length, 11);
      assert.equal(longPolicy.request().postDataJSON().tiers[0].daysBefore, 1);
      assert.equal(longPolicy.request().postDataJSON().tiers[10].daysBefore, 30);
      await policyForm.getByText(/Saved policy version/).waitFor();
      console.log('GEN-05 hotel tier paging passed: native hidden-field validation, backend indexed error, retained values and complete eleven-row payload');

      const travellerPage = await reader.context().newPage();
      try {
        await travellerPage.goto(webOrigin + '/hotels/' + createdHotel.id + '?' + new URLSearchParams({
          checkInDate: stayStart, checkOutDate: stayEnd, guests: '2', rooms: '1'
        }));
        await travellerPage.getByRole('button', { name: 'Select room GEN02-102', exact: true }).click();
        const ages = travellerPage.locator('input[placeholder="e.g. 4, 12"]');
        await ages.fill('invalid');
        const previewButton = travellerPage.getByRole('button', { name: 'Preview reservation', exact: true });
        await previewButton.click();
        await assertInline(ages, 'Enter each child’s age from 0 to 17, separated by commas.');
        assert.equal(await ages.inputValue(), 'invalid');
        await ages.fill('7');
        const [guestPreview] = await Promise.all([
          travellerPage.waitForResponse(response => response.url() === webOrigin + '/api/hotel-bookings/preview' && response.request().method() === 'POST'),
          previewButton.click()
        ]);
        assert.ok(guestPreview.ok());
        await travellerPage.getByRole('heading', { name: 'Review your reservation', exact: true }).waitFor();
        console.log('GEN-02 hotel guest validation passed: child-age association, retention and real quote recovery');

        await travellerPage.goto(webOrigin + '/flights', coldRouteNavigation);
        const from = travellerPage.locator('input[name="departureAirportCode"]');
        const to = travellerPage.locator('input[name="arrivalAirportCode"]');
        await from.fill('CAI');
        await to.fill('CAI');
        await travellerPage.locator('input[name="departureDate"]').fill(stayStart);
        const findFlights = travellerPage.getByRole('button', { name: 'Search flights', exact: true });
        await findFlights.click();
        await assertInline(to, 'Choose two different airports for your journey.');
        assert.equal(await from.inputValue(), 'CAI');
        await to.fill('LHR');
        const [flightSearch] = await Promise.all([
          travellerPage.waitForResponse(response => response.url().startsWith(webOrigin + '/api/flights/search?') && response.request().method() === 'GET'),
          findFlights.click()
        ]);
        assert.ok(flightSearch.ok());
        console.log('GEN-02 flight search validation passed: airport association and successful search');

        // Real airline creation and administrator DTO validation.
        await hotelPage.goto(webOrigin + '/flights/manage', coldRouteNavigation);
        const airlineForm = hotelPage.locator('form').filter({
          has: hotelPage.getByRole('button', { name: 'Create airline profile', exact: true })
        });
        const airlineCode = airlineForm.locator('input[name="code"]');
        await airlineForm.locator('input[name="name"]').fill('GEN02 Test Airline');
        await airlineCode.fill('G2');
        const createAirlineButton = airlineForm.getByRole('button', { name: 'Create airline profile', exact: true });
        async function createAirlineResponse() {
          const [response] = await Promise.all([
            hotelPage.waitForResponse(result => result.url() === webOrigin + '/api/airlines' && result.request().method() === 'POST'),
            createAirlineButton.click()
          ]);
          return response;
        }
        const airlineCreated = await createAirlineResponse();
        assert.equal(airlineCreated.status(), 201);
        const airline = await airlineCreated.json();
        await hotelPage.getByText(/GEN02 Test Airline created/).waitFor();
        const duplicateAirline = await createAirlineResponse();
        assert.equal(duplicateAirline.status(), 409);
        const duplicateAirlineBody = await duplicateAirline.json();
        assert.equal(duplicateAirlineBody.code, 'DUPLICATE_AIRLINE_CODE');
        await assertInline(airlineCode, duplicateAirlineBody.message);
        assert.equal(await airlineForm.locator('input[name="name"]').inputValue(), 'GEN02 Test Airline');
        await airlineCode.fill('G3');
        assert.equal((await createAirlineResponse()).status(), 201);
        console.log('GEN-02 airline validation passed: duplicate code associated with its field and corrected');

        await hotelPage.goto(webOrigin + '/admin', coldRouteNavigation);
        await hotelPage.getByText('Create moderator', { exact: true }).click();
        const adminForm = hotelPage.getByRole('form', { name: 'Create moderator account' });
        const moderatorName = adminForm.locator('input[name="name"]');
        const airlineEmail = 'gen02-airline@example.com';
        await moderatorName.fill('   ');
        await adminForm.locator('input[name="email"]').fill(airlineEmail);
        await adminForm.locator('select[name="role"]').selectOption('AirlineModerator');
        await adminForm.locator('input[name="providerId"]').fill(airline.id);
        await adminForm.locator('input[name="temporaryPassword"]').fill('AirlineTemporary12345');
        const createModeratorButton = adminForm.getByRole('button', { name: 'Create moderator account', exact: true });
        async function createModeratorResponse() {
          const [response] = await Promise.all([
            hotelPage.waitForResponse(result => result.url() === webOrigin + '/api/admin/moderators' && result.request().method() === 'POST'),
            createModeratorButton.click()
          ]);
          return response;
        }
        const invalidModerator = await createModeratorResponse();
        assert.equal(invalidModerator.status(), 400);
        const moderatorError = (await invalidModerator.json()).fieldErrors.find(error => error.field === 'name');
        assert.ok(moderatorError?.message);
        await assertInline(moderatorName, moderatorError.message);
        assert.equal(await adminForm.locator('input[name="providerId"]').inputValue(), airline.id);
        await moderatorName.fill('GEN02 Airline Moderator');
        assert.equal((await createModeratorResponse()).status(), 201);
        console.log('GEN-02 administrator validation passed: real moderator rejection, retention and recovery');

        await hotelPage.getByRole('button', { name: 'Audit log', exact: true }).click();
        const auditFilters = hotelPage.getByRole('form', { name: 'Filter audit log' });
        const actorField = auditFilters.locator('input[name="actorId"]');
        const auditReadsByActor = [];
        const recordAuditRead = request => { const url = new URL(request.url()); if (url.pathname === '/api/admin/audit-logs' && url.searchParams.has('actorId')) auditReadsByActor.push(url.searchParams.get('actorId')); };
        hotelPage.on('request', recordAuditRead);
        await actorField.fill('not-a-valid-id');
        await auditFilters.getByRole('button', { name: 'Filter audit log', exact: true }).click();
        await assertInline(actorField, 'Enter a 24-character actor ID using only the digits 0-9 and the letters a-f.');
        assert.equal(await actorField.inputValue(), 'not-a-valid-id');
        assert.deepEqual(auditReadsByActor, [], 'an invalid actor ID sends no audit read');
        const administratorId = (await (await hotelPage.request.get(webOrigin + '/api/auth/me')).json()).id;
        await actorField.fill(administratorId);
        assert.notEqual(await actorField.getAttribute('aria-invalid'), 'true');
        await auditFilters.getByRole('button', { name: 'Filter audit log', exact: true }).click();
        await hotelPage.getByRole('group', { name: 'Audit log results' }).locator('li').first().waitFor();
        assert.ok(auditReadsByActor.length >= 1 && auditReadsByActor.every(value => value === administratorId), 'the corrected actor ID is sent');
        hotelPage.off('request', recordAuditRead);
        console.log('GEN-02 audit filter validation passed: invalid actor ID shown at its field, value kept, no request sent, valid ID recovers');
        const auditResults = hotelPage.getByRole('group', { name: 'Audit log results' });
        const createdRow = auditResults.locator('li').filter({ has: hotelPage.getByRole('heading', { name: 'Account Created', exact: true }) }).first();
        await expect(createdRow.locator('p').first()).toHaveText('Account Created');
        await expect(auditResults).not.toContainText('AccountCreated');
        console.log('GEN-07 audit wording passed: a system-recorded reason is shown as readable text, never the raw action name');

        const airlineContext = await browser.newContext();
        try {
          const airlinePage = await airlineContext.newPage();
          await airlinePage.goto(webOrigin + '/account');
          await airlinePage.locator('#login-email').fill(airlineEmail);
          await airlinePage.locator('#login-password').fill('AirlineTemporary12345');
          await airlinePage.getByRole('button', { name: 'Sign in', exact: true }).click();
          await airlinePage.locator('input[name="currentPassword"]').fill('AirlineTemporary12345');
          await airlinePage.locator('input[name="newPassword"]').fill('AirlineUpdated12345');
          await airlinePage.getByRole('button', { name: 'Change password', exact: true }).click();
          await airlinePage.getByText('Password changed. Sign in again with your new password.', { exact: true }).waitFor();
          await airlinePage.goto(webOrigin + '/account');
          await airlinePage.locator('#login-email').fill(airlineEmail);
          await airlinePage.locator('#login-password').fill('AirlineUpdated12345');
          await airlinePage.getByRole('button', { name: 'Sign in', exact: true }).click();
          await airlinePage.waitForURL(webOrigin + '/flights/manage');

          const requestHeaders = { Origin: webOrigin };
          assert.ok((await airlinePage.request.put(webOrigin + '/api/airlines/' + airline.id + '/baggage-policy', {
            headers: requestHeaders, data: { extraBagUnitPriceMinor: 2500, maxExtraBagCount: 2 }
          })).ok());
          assert.ok((await airlinePage.request.put(webOrigin + '/api/airlines/' + airline.id + '/cancellation-policy', {
            headers: requestHeaders, data: { tiers: [{ daysBefore: 1, refundPercentage: 50 }] }
          })).ok());

          // GEN-05: retain uncontrolled named inputs and their full FormData across pages.
          assert.ok((await airlinePage.request.put(webOrigin + '/api/airlines/' + airline.id + '/cancellation-policy', {
            headers: requestHeaders, data: { tiers: Array.from({length: 11}, (_, i) => ({ daysBefore: i + 1, refundPercentage: 50 })) }
          })).ok());
          await airlinePage.reload(coldRouteNavigation);
          await airlinePage.getByText('Edit profile and policies', { exact: true }).click();
          const airlineTiers = airlinePage.locator('form').filter({has: airlinePage.getByRole('button', { name: 'Save cancellation tiers', exact: true })});
          const airlineTierPages = airlineTiers.getByRole('navigation', { name: 'Editable airline cancellation tiers pages' });
          const airlinePercentages = airlineTiers.locator('input[name^="percent"]');
          await expect(airlineTierPages.getByRole('status')).toHaveText(/Page 1 of 2/);
          await expect(airlinePercentages).toHaveCount(11);
          await expect(airlineTiers.locator('input[name^="percent"]:visible')).toHaveCount(10);
          await airlinePercentages.nth(0).fill('51');
          await airlineTierPages.getByRole('button', {name: 'Next', exact: true}).click();
          await expect(airlineTierPages.getByRole('status')).toHaveText(/Page 2 of 2/);
          await expect(airlineTiers.locator('input[name^="percent"]:visible')).toHaveCount(1);
          await airlinePercentages.nth(10).fill('37');
          await airlineTierPages.getByRole('button', {name: 'Previous', exact: true}).click();
          await expect(airlineTierPages.getByRole('status')).toHaveText(/Page 1 of 2/);
          await expect(airlinePercentages.nth(0)).toHaveValue('51');
          const [savedAirlineTiers] = await Promise.all([
            airlinePage.waitForResponse(response => response.url() === webOrigin + '/api/airlines/' + airline.id + '/cancellation-policy' && response.request().method() === 'PUT'),
            airlineTiers.getByRole('button', {name: 'Save cancellation tiers', exact: true}).click()
          ]);
          assert.ok(savedAirlineTiers.ok());
          const airlinePayload = savedAirlineTiers.request().postDataJSON().tiers;
          assert.equal(airlinePayload.length, 11);
          assert.equal(airlinePayload[0].refundPercentage, 51);
          assert.equal(airlinePayload[10].refundPercentage, 37);
          console.log('GEN-05 airline tier paging passed: uncontrolled inputs retained and all eleven rows submitted');

          await airlinePage.getByText('Schedule a new flight', { exact: true }).click();
          const scheduleForm = airlinePage.locator('form').filter({
            has: airlinePage.getByRole('button', { name: 'Create scheduled flight', exact: true })
          });
          await scheduleForm.locator('input[name="number"]').fill('G2001');
          await scheduleForm.locator('input[name="departureAirportCode"]').fill('CAI');
          const arrivalAirport = scheduleForm.locator('input[name="arrivalAirportCode"]');
          await arrivalAirport.fill('CAI');
          await scheduleForm.locator('input[name="departure"]').fill(stayStart + 'T10:00');
          await scheduleForm.locator('input[name="arrival"]').fill(stayStart + 'T15:00');
          const schedule = scheduleForm.getByRole('button', { name: 'Create scheduled flight', exact: true });
          async function scheduleResponse() {
            const [response] = await Promise.all([
              airlinePage.waitForResponse(result => result.url() === webOrigin + '/api/flights' && result.request().method() === 'POST'),
              schedule.click()
            ]);
            return response;
          }
          const rejectedSchedule = await scheduleResponse();
          assert.equal(rejectedSchedule.status(), 400);
          const rejectedScheduleBody = await rejectedSchedule.json();
          assert.equal(rejectedScheduleBody.code, 'SAME_AIRPORTS');
          await assertInline(arrivalAirport, rejectedScheduleBody.message);
          await arrivalAirport.fill('LHR');
          const validSchedule = await scheduleResponse();
          assert.equal(validSchedule.status(), 201);
          const flight = await validSchedule.json();
          const cabin = await airlinePage.request.post(webOrigin + '/api/flights/' + flight.id + '/cabins', {
            headers: { ...requestHeaders, 'Idempotency-Key': crypto.randomUUID() },
            data: { cabinClass: 'Economy', capacity: 10, fareMinor: 15000, freeBagCount: 1, maxBagWeightKg: 23, seatLayout: { firstRow: 1, lastRow: 5, letters: ['A', 'B'] } }
          });
          assert.ok(cabin.ok());
          console.log('GEN-02 flight schedule validation passed: real same-airport rejection and successful correction');

          await travellerPage.goto(webOrigin + '/flights/book?' + new URLSearchParams({ out: flight.id, cabin: 'Economy', count: '2' }), coldRouteNavigation);
          await travellerPage.getByRole('region', { name: 'Flight 1', exact: true }).waitFor();
          await travellerPage.locator('input[name="name"]').fill('First Traveller');
          await travellerPage.locator('input[name="birth"]').fill(futureDate(30));
          await travellerPage.locator('input[name="document"]').fill('TEST-DOC-1');
          await travellerPage.getByRole('button', { name: 'Next passenger', exact: false }).click();
          await travellerPage.locator('input[name="name"]').fill('Second Traveller');
          await travellerPage.locator('input[name="birth"]').fill('1990-01-01');
          await travellerPage.locator('input[name="document"]').fill('TEST-DOC-2');
          const [invalidPassenger] = await Promise.all([
            travellerPage.waitForResponse(result => result.url() === webOrigin + '/api/flight-bookings' && result.request().method() === 'POST'),
            travellerPage.getByRole('button', { name: 'Review booking', exact: false }).click()
          ]);
          assert.equal(invalidPassenger.status(), 400);
          const birthError = await invalidPassenger.json();
          assert.equal(birthError.code, 'BIRTH_DATE_AFTER_TRAVEL');
          await travellerPage.getByRole('heading', { name: 'Traveller 1 of 2', exact: true }).waitFor();
          const birth = travellerPage.locator('input[name="birth"]');
          await assertInline(birth, birthError.message);
          assert.equal(await travellerPage.locator('input[name="document"]').inputValue(), 'TEST-DOC-1');
          await birth.fill('1991-01-01');
          await travellerPage.getByRole('button', { name: 'Next passenger', exact: false }).click();
          assert.equal(await travellerPage.locator('input[name="document"]').inputValue(), 'TEST-DOC-2');
          const [validPassengers] = await Promise.all([
            travellerPage.waitForResponse(result => result.url() === webOrigin + '/api/flight-bookings' && result.request().method() === 'POST'),
            travellerPage.getByRole('button', { name: 'Review booking', exact: false }).click()
          ]);
          assert.ok(validPassengers.ok());
          await travellerPage.getByRole('heading', { name: 'Review your booking', exact: true }).waitFor();
          console.log('GEN-02 passenger validation passed: earlier passenger reopened, field error associated and both passengers retained');

          // GEN-02 / FLT-28: browser contract test, not a payment or seat-transaction test.
          // Reuse the real quote, but intercept only a synthetic booking's read and seat responses.
          // The real backend seat transactions are covered by flights-seats-http.test.mjs.
          const seatQuote = await validPassengers.json();
          const syntheticBookingId = new mongoose.Types.ObjectId().toHexString();
          const bookingUrl = webOrigin + '/api/flight-bookings/' + syntheticBookingId;
          const syntheticBooking = {
            summary: { id: syntheticBookingId, kind: 'Flight', reference: 'BROWSER-SEAT-FIXTURE', providerName: 'GEN02 Test Airline',
              travelStartDate: stayStart, travelEndDate: stayStart, totalMinor: seatQuote.totalMinor, currency: 'EGP',
              status: 'Confirmed', holdExpiresAt: null, invalidationReason: null, refund: null },
            segments: seatQuote.segments, passengers: seatQuote.selection.passengers.map(p => ({ ...p, seats: [] })),
            cancellation: null
          };
          const seatPage = await travellerPage.context().newPage();
          try {
            let attempt = 0;
            const rejections = [
              { status: 400, code: 'INVALID_SEAT', message: 'Seat 9A does not exist in this cabin' },
              { status: 409, code: 'SEAT_TAKEN', message: 'This seat is already taken; choose another seat' },
              { status: 409, code: 'SEAT_NOT_APPLICABLE', message: 'This traveler does not occupy a seat' },
              { status: 409, code: 'STATE_CONFLICT', message: 'The booking changed while choosing a seat; reload and retry' }
            ];
            const expectedSeats = ['9A', '1B', '2A', '2B', '1A'];
            await seatPage.route(bookingUrl, async route => {
              assert.equal(route.request().method(), 'GET');
              await route.fulfill({ status: 200, json: syntheticBooking });
            });
            await seatPage.route(bookingUrl + '/seat', async route => {
              assert.equal(route.request().method(), 'PATCH');
              const body = route.request().postDataJSON();
              assert.deepEqual(body, { segmentIndex: 0, passengerIndex: 1, seatNumber: expectedSeats[attempt] });
              assert.ok(route.request().headers()['idempotency-key']);
              const rejection = rejections[attempt++];
              if (rejection) {
                await route.fulfill({ status: rejection.status, json: { code: rejection.code, message: rejection.message, requestId: 'browser-seat-fixture', fieldErrors: [] } });
              } else {
                syntheticBooking.passengers[1].seats = [{ segmentIndex: 0, seatNumber: '1A' }];
                await route.fulfill({ status: 200, json: syntheticBooking });
              }
            });
            await seatPage.goto(webOrigin + '/flights/bookings/' + syntheticBookingId, coldRouteNavigation);
            const seatForm = seatPage.getByRole('form', { name: 'Choose a seat', exact: true });
            const passenger = seatForm.locator('select[name="passenger"]');
            const seat = seatForm.locator('input[name="seat"]');
            const saveSeat = seatForm.getByRole('button', { name: 'Save seat', exact: true });
            await passenger.selectOption('1');
            for (let n = 0; n < rejections.length; n++) {
              await seat.fill(expectedSeats[n]);
              const [response] = await Promise.all([
                seatPage.waitForResponse(result => result.url() === bookingUrl + '/seat' && result.request().method() === 'PATCH'),
                saveSeat.click()
              ]);
              const rejection = rejections[n];
              assert.equal(response.status(), rejection.status);
              if (n < 2) await assertInline(seat, rejection.message);
              else if (n === 2) await assertInline(passenger, rejection.message);
              else {
                await seatForm.getByRole('alert').filter({ hasText: rejection.message }).waitFor();
                assert.notEqual(await seat.getAttribute('aria-invalid'), 'true');
                assert.notEqual(await passenger.getAttribute('aria-invalid'), 'true');
              }
              assert.equal(await passenger.inputValue(), '1');
              assert.equal(await seat.inputValue(), expectedSeats[n]);
            }
            await seat.fill('1a');
            assert.notEqual(await seat.getAttribute('aria-invalid'), 'true');
            assert.notEqual(await passenger.getAttribute('aria-invalid'), 'true');
            const [correctedSeat] = await Promise.all([
              seatPage.waitForResponse(result => result.url() === bookingUrl + '/seat' && result.request().method() === 'PATCH'),
              saveSeat.click()
            ]);
            assert.equal(correctedSeat.status(), 200);
            await seatPage.getByText('Second Traveller · ' + flight.flightNumber + ' seat 1A', { exact: true }).waitFor();
            assert.equal(attempt, 5);
            console.log('GEN-02 seat validation browser contract passed: invalid and taken seat, passenger feedback, general state conflict, retained values and corrected response (synthetic booking; no payment)');
            // FLT-27 browser contract only: real component interactions with a
            // deterministic synthetic journal. The composed HTTP regression owns
            // strict MongoDB and signed provider settlement evidence.
            const replacementId = new mongoose.Types.ObjectId().toHexString();
            const modificationId = new mongoose.Types.ObjectId().toHexString();
            const originalSegment = syntheticBooking.segments[0];
            const originalTotal = syntheticBooking.summary.totalMinor;
            const replacementFlight = { ...originalSegment.flight, id: replacementId, flightNumber: 'MOD-TEST-27' };
            const replacement = { ...originalSegment, flight: replacementFlight, totalMinor: originalSegment.totalMinor - 100 };
            const fingerprint = 'a'.repeat(64);
            const deadline = new Date(Date.now() + 600000).toISOString();
            const policy = seatQuote.cancellationPolicy;
            const snapshot = segment => ({ flightId: segment.flight.id, flightNumber: segment.flight.flightNumber,
              departureAirportCode: segment.flight.departureAirport.id, arrivalAirportCode: segment.flight.arrivalAirport.id,
              departureAt: segment.flight.departureAt, arrivalAt: segment.flight.arrivalAt, cabinClass: segment.cabinClass, seatCount: segment.seatCount });
            let journal = { id: modificationId, bookingId: syntheticBookingId, segmentIndex: 0, originalFlightId: originalSegment.flight.id,
              replacementFlightId: replacementId, original: snapshot(originalSegment), replacement: snapshot(replacement), originalTotalMinor: originalTotal, replacementTotalMinor: originalTotal - 100,
              differenceMinor: -100, currency: 'EGP', status: 'Held', deadline, releaseReason: null,
              quoteFingerprint: fingerprint, replacementCancellationPolicy: policy, paymentId: null, appliedAt: null };
            let reserved = 0, confirmedChange = 0;
            let enabled = false;
            let active = false;
            let paymentStatus = 'Pending';
            const adjustmentPaymentId = new mongoose.Types.ObjectId().toHexString();
            let delta = -100;
            await seatPage.route(url => url.pathname === '/api/flights/search', async route => {
              const query = new URL(route.request().url()).searchParams;
              assert.equal(query.get('departureAirportCode'), originalSegment.flight.departureAirport.id);
              assert.equal(query.get('arrivalAirportCode'), originalSegment.flight.arrivalAirport.id);
              assert.equal(query.get('cabinClass'), originalSegment.cabinClass);
              assert.equal(query.get('passengerCount'), String(originalSegment.seatCount));
              await route.fulfill({ status: 200, json: { outbound: { items: [replacementFlight], page: 1, pageSize: 10, total: 1 }, return: null } });
            });
            await seatPage.route(bookingUrl + '/modification-quote', async route => {
              assert.equal(route.request().method(), 'POST');
              assert.deepEqual(route.request().postDataJSON(), { segmentIndex: 0, replacementFlightId: replacementId });
              await route.fulfill({ status: 200, json: { bookingId: syntheticBookingId, bookingRevision: 0, segmentIndex: 0,
                originalFlightId: originalSegment.flight.id, replacement, originalTotalMinor: originalTotal,
                replacementTotalMinor: originalTotal + delta, differenceMinor: delta, additionalPaymentMinor: Math.max(delta, 0),
                refundMinor: Math.max(-delta, 0), currency: 'EGP', replacementCancellationPolicy: policy, fingerprint,
                computedAt: new Date().toISOString(), reservesInventory: false } });
            });
            await seatPage.route(bookingUrl + '/modifications', async route => {
              if (route.request().method() === 'GET') {
                await route.fulfill({ status: 200, json: { enabled, active: enabled && active ? journal : null } }); return;
              }
              assert.equal(route.request().method(), 'POST');
              assert.ok(route.request().headers()['idempotency-key']);
              assert.deepEqual(route.request().postDataJSON(), { segmentIndex: 0, replacementFlightId: replacementId, quoteFingerprint: fingerprint });
              reserved++; active = true;
              await route.fulfill({ status: 201, json: journal });
            });
            await seatPage.route(bookingUrl + '/modifications/' + modificationId, async route => {
              assert.equal(route.request().method(), 'GET');
              await route.fulfill({ status: 200, json: journal });
            });
            await seatPage.route(bookingUrl + '/change-flight', async route => {
              assert.equal(route.request().method(), 'PATCH');
              assert.deepEqual(route.request().postDataJSON(), { modificationId, quoteFingerprint: fingerprint, confirmed: true });
              confirmedChange++;
              if (delta > 0) { journal = { ...journal, paymentId: adjustmentPaymentId }; }
              else {
                journal = { ...journal, status: 'Applied', appliedAt: new Date().toISOString() }; active = false;
                syntheticBooking.summary.totalMinor = originalTotal + delta;
                if (delta < 0) syntheticBooking.summary.refundSummary = { amountMinor: -delta, refundedMinor: 0, pendingMinor: -delta,
                  failedMinor: 0, count: 1, currency: 'EGP', status: 'Pending', updatedAt: new Date().toISOString() };
                syntheticBooking.segments[0] = replacement;
              }
              await route.fulfill({ status: 200, json: syntheticBooking });
            });
            const detailUrl = webOrigin + '/flights/bookings/' + syntheticBookingId;
            await seatPage.goto(detailUrl + '/change-flight', coldRouteNavigation);
            await seatPage.getByText('Flight changes are unavailable in this deployment.', { exact: true }).waitFor();
            await seatPage.goto(detailUrl, coldRouteNavigation);
            await expect(seatPage.getByRole('link', { name: 'Change flight', exact: true })).toHaveCount(0);
            enabled = true;
            await seatPage.reload(coldRouteNavigation);
            await seatPage.getByRole('link', { name: 'Change flight', exact: true }).click();
            await seatPage.getByRole('heading', { name: 'Find a replacement flight', exact: true }).waitFor();
            await seatPage.locator('input[name="departureDate"]').fill(originalSegment.flight.departureLocal.date);
            await seatPage.getByRole('button', { name: 'Find flights', exact: true }).click();
            await seatPage.getByRole('button', { name: 'Review MOD-TEST-27', exact: true }).click();
            await seatPage.getByRole('heading', { name: 'Review MOD-TEST-27', exact: true }).waitFor();
            assert.equal(reserved, 0, 'quotation is non-reserving');
            await seatPage.getByRole('button', { name: 'Reserve replacement', exact: true }).click();
            await expect(seatPage).toHaveURL(new RegExp('modification=' + modificationId));
            // Discard the client reservation state and URL; server discovery owns recovery.
            await seatPage.evaluate(() => sessionStorage.clear());
            await seatPage.goto(detailUrl, coldRouteNavigation);
            await seatPage.getByRole('link', { name: 'Resume flight change', exact: true }).click();
            await expect(seatPage).toHaveURL(new RegExp('modification=' + modificationId));
            const recoveredFlight = seatPage.getByRole('region', { name: 'Replacement flight', exact: true });
            await expect(recoveredFlight).toContainText('MOD-TEST-27');
            await expect(recoveredFlight).toContainText(originalSegment.flight.departureAirport.id);
            await expect(recoveredFlight).toContainText(originalSegment.flight.arrivalAirport.id);
            await expect(recoveredFlight.locator('time').first()).toHaveAttribute('datetime', replacementFlight.departureAt);
            const confirmChange = seatPage.getByRole('button', { name: 'Confirm flight change', exact: true });
            await expect(confirmChange).toBeDisabled();
            await seatPage.getByRole('checkbox', { name: /I accept the replacement fare/ }).check();
            await confirmChange.click();
            await seatPage.getByText('The flight change has been applied by the server.', { exact: true }).waitFor();
            assert.equal(reserved, 1); assert.equal(confirmedChange, 1);
            await seatPage.getByRole('link', { name: 'View updated booking', exact: true }).click();
            await expect(seatPage.getByRole('region', { name: 'Booking refund summary' })).toContainText('Pending: EGP');
            console.log('FLT-27 browser contract: availability, fixed-route search, quote, reservation, server recovery, consent and applied refund obligation (synthetic journal; no real provider)');

            // Recover prepared higher/equal fare journals from a bare URL. No Stripe browser network or card simulation is payment acceptance.
            await seatPage.route(webOrigin + '/api/payments/' + adjustmentPaymentId, async route => {
              await route.fulfill({ status: 200, json: { id: adjustmentPaymentId, bookingKind: 'Flight', bookingId: syntheticBookingId,
                amountMinor: 500, currency: 'EGP', status: paymentStatus, holdExpiresAt: deadline } });
            });
            for (const difference of [0, 500]) {
              delta = difference; active = true; paymentStatus = 'Pending';
              syntheticBooking.summary.totalMinor = originalTotal;
              syntheticBooking.segments[0] = originalSegment;
              delete syntheticBooking.summary.refundSummary;
              journal = { ...journal, status: 'Held', appliedAt: null, paymentId: null, differenceMinor: delta, replacementTotalMinor: originalTotal + delta };
              await seatPage.goto(detailUrl + '/change-flight', coldRouteNavigation);
              const confirmNext = seatPage.getByRole('button', { name: 'Confirm flight change', exact: true });
              await expect(confirmNext).toBeDisabled();
              await seatPage.getByRole('checkbox', { name: /I accept the replacement fare/ }).check();
              await confirmNext.click();
              if (delta === 0) {
                await seatPage.getByText('The flight change has been applied by the server.', { exact: true }).waitFor();
                await expect(seatPage.getByRole('heading', { name: 'Additional payment', exact: true })).toHaveCount(0);
              } else {
                await seatPage.getByText('Payment status: Pending', { exact: true }).waitFor();
                assert.equal(syntheticBooking.summary.totalMinor, originalTotal);
                await expect(seatPage.getByText('The flight change has been applied by the server.', { exact: true })).toHaveCount(0);
                paymentStatus = 'Processing';
                await seatPage.getByRole('button', { name: 'Refresh modification status', exact: true }).click();
                await seatPage.getByText('Payment status: Processing', { exact: true }).waitFor();
                await expect(seatPage.getByRole('button', { name: 'Open secure payment', exact: true })).toHaveCount(0);
                paymentStatus = 'Succeeded'; active = false;
                journal = { ...journal, status: 'Applied', appliedAt: new Date().toISOString() };
                syntheticBooking.summary.totalMinor = originalTotal + delta;
                await seatPage.getByRole('button', { name: 'Refresh modification status', exact: true }).click();
                await seatPage.getByText('The flight change has been applied by the server.', { exact: true }).waitFor();
              }
            }
            assert.equal(confirmedChange, 3);
            console.log('FLT-27 browser contract: equal fare and higher fare pending/processing/applied journal states (synthetic provider states)');
            // Separate return-leg fixture: exercise the actual segment picker,
            // reverse-route search, effective policy review and recovery.
            const returnId = new mongoose.Types.ObjectId().toHexString();
            const returnReplacementId = new mongoose.Types.ObjectId().toHexString();
            const returnJournalId = new mongoose.Types.ObjectId().toHexString();
            const returnDeparture = new Date(Date.parse(originalSegment.flight.arrivalAt) + 3 * 86400000).toISOString();
            const returnArrival = new Date(Date.parse(returnDeparture) + 5 * 3600000).toISOString();
            const nextDeparture = new Date(Date.parse(returnDeparture) + 86400000).toISOString();
            const nextArrival = new Date(Date.parse(returnArrival) + 86400000).toISOString();
            const reverse = { ...originalSegment, flight: { ...originalSegment.flight, id: returnId, flightNumber: 'MOD-RETURN-OLD',
              departureAirport: originalSegment.flight.arrivalAirport, arrivalAirport: originalSegment.flight.departureAirport,
              departureAt: returnDeparture, arrivalAt: returnArrival } };
            const reverseReplacement = { ...reverse, flight: { ...reverse.flight, id: returnReplacementId, flightNumber: 'MOD-RETURN-NEW',
              departureAt: nextDeparture, arrivalAt: nextArrival, departureLocal: { ...reverse.flight.departureLocal, date: nextDeparture.slice(0,10) } } };
            syntheticBooking.segments = [originalSegment, reverse];
            const roundTotal = originalSegment.totalMinor + reverse.totalMinor;
            syntheticBooking.summary.totalMinor = roundTotal;
            active = false;
            const returnPolicy = { version: 7, tiers: [{ daysBefore: 7, refundPercentage: 100 }] };
            journal = { ...journal, id: returnJournalId, segmentIndex: 1, originalFlightId: returnId, replacementFlightId: returnReplacementId,
              original: snapshot(reverse), replacement: snapshot(reverseReplacement), originalTotalMinor: roundTotal,
              replacementTotalMinor: roundTotal, differenceMinor: 0, status: 'Held', paymentId: null, appliedAt: null, replacementCancellationPolicy: returnPolicy };
            await seatPage.unroute(bookingUrl + '/modifications');
            await seatPage.unroute(bookingUrl + '/modification-quote');
            await seatPage.unroute(bookingUrl + '/change-flight');
            await seatPage.route(url => url.pathname === '/api/flights/search', async route => {
              const query = new URL(route.request().url()).searchParams;
              assert.equal(query.get('departureAirportCode'), reverse.flight.departureAirport.id);
              assert.equal(query.get('arrivalAirportCode'), reverse.flight.arrivalAirport.id);
              assert.equal(query.get('cabinClass'), reverse.cabinClass);
              await route.fulfill({ status: 200, json: { outbound: { items: [reverseReplacement.flight], page: 1, pageSize: 10, total: 1 }, return: null } });
            });
            await seatPage.route(bookingUrl + '/modification-quote', async route => {
              assert.deepEqual(route.request().postDataJSON(), { segmentIndex: 1, replacementFlightId: returnReplacementId });
              await route.fulfill({ status: 200, json: { bookingId: syntheticBookingId, bookingRevision: 0, segmentIndex: 1, originalFlightId: returnId,
                replacement: reverseReplacement, originalTotalMinor: roundTotal, replacementTotalMinor: roundTotal, differenceMinor: 0,
                additionalPaymentMinor: 0, refundMinor: 0, currency: 'EGP', replacementCancellationPolicy: returnPolicy,
                fingerprint, computedAt: new Date().toISOString(), reservesInventory: false } });
            });
            await seatPage.route(bookingUrl + '/modifications', async route => {
              if (route.request().method() === 'GET') { await route.fulfill({ status: 200, json: { enabled: true, active: active ? journal : null } }); return; }
              assert.deepEqual(route.request().postDataJSON(), { segmentIndex: 1, replacementFlightId: returnReplacementId, quoteFingerprint: fingerprint });
              assert.ok(route.request().headers()['idempotency-key']);
              active = true; await route.fulfill({ status: 201, json: journal });
            });
            await seatPage.route(bookingUrl + '/modifications/' + returnJournalId, async route => {
              await route.fulfill({ status: 200, json: journal });
            });
            await seatPage.route(bookingUrl + '/change-flight', async route => {
              assert.deepEqual(route.request().postDataJSON(), { modificationId: returnJournalId, quoteFingerprint: fingerprint, confirmed: true });
              journal = { ...journal, status: 'Applied', appliedAt: new Date().toISOString() }; active = false;
              syntheticBooking.segments[1] = reverseReplacement;
              await route.fulfill({ status: 200, json: syntheticBooking });
            });
            await seatPage.goto(detailUrl + '/change-flight', coldRouteNavigation);
            await seatPage.locator('select[name="segmentIndex"]').selectOption('1');
            await seatPage.locator('input[name="departureDate"]').fill(nextDeparture.slice(0,10));
            await seatPage.getByRole('button', { name: 'Find flights', exact: true }).click();
            await seatPage.getByRole('button', { name: 'Review MOD-RETURN-NEW', exact: true }).click();
            await seatPage.getByRole('button', { name: 'Reserve replacement', exact: true }).click();
            await expect(seatPage).toHaveURL(new RegExp('modification=' + returnJournalId));
            // Leave the previous document before observing recovery: its journal poll
            // must not satisfy the new navigation's response waiter. Chromium can
            // discard the old response body on navigation, so verify the exact GET
            // and status, then let the application validate and render the journal.
            await seatPage.goto('about:blank', coldRouteNavigation);
            const recoveryStartedAt = Date.now();
            const [recoveredReturn] = await Promise.all([
              seatPage.waitForResponse(response => response.url() === bookingUrl + '/modifications/' + returnJournalId && response.request().method() === 'GET'),
              seatPage.goto(detailUrl + '/change-flight', coldRouteNavigation),
            ]);
            assert.equal(recoveredReturn.status(), 200);
            console.log('FLT-27 return recovery: journal response observed', { elapsedMilliseconds: Date.now() - recoveryStartedAt });
            await expect(seatPage.getByRole('region', { name: 'Replacement flight', exact: true })).toContainText('MOD-RETURN-NEW');
            await expect(seatPage).toHaveURL(new RegExp('modification=' + returnJournalId));
            await expect(seatPage.getByText('The accepted outbound cancellation policy remains in effect.', { exact: true })).toBeVisible();
            await expect(seatPage.getByRole('button', { name: 'Confirm flight change', exact: true })).toBeDisabled();
            await seatPage.getByRole('checkbox', { name: /I accept the replacement fare/ }).check();
            await seatPage.getByRole('button', { name: 'Confirm flight change', exact: true }).click();
            await seatPage.getByText('The flight change has been applied by the server.', { exact: true }).waitFor();
            assert.equal(syntheticBooking.segments[0].flight.id, originalSegment.flight.id);
            console.log('FLT-27 browser contract: return-leg discovery, frozen schedule recovery and outbound policy disclosure (synthetic journal)');


          } finally {
            await seatPage.close();
          }

        } finally {
          await airlineContext.close();
        }
      } finally {
        await travellerPage.close();
      }

      // The existing author session and real API own these independent planner and media fixtures.
      const authorPage = await author.context().newPage();
      try {
        const createdTrip = await authorPage.request.post(webOrigin + '/api/itineraries', {
          headers: { Origin: webOrigin, 'Idempotency-Key': crypto.randomUUID() },
          data: { title: 'GEN02 validation trip', countryCodes: ['EG'], startDate: stayStart }
        });
        assert.equal(createdTrip.status(), 201);
        const trip = await createdTrip.json();
        const createdDay = await authorPage.request.post(webOrigin + '/api/itineraries/' + trip.id + '/days', {
          headers: { Origin: webOrigin, 'Idempotency-Key': crypto.randomUUID() },
          data: { cityId: 'cairo' }
        });
        assert.equal(createdDay.status(), 201);
        const day = await createdDay.json();
        await authorPage.goto(webOrigin + '/itineraries/' + trip.id, coldRouteNavigation);
        await authorPage.getByRole('button', { name: 'New activity', exact: true }).click();
        const activityForm = authorPage.locator('#studio-activity-inspector').getByRole('form', { name: 'Add activity', exact: true });
        await activityForm.locator('input[name="name"]').fill('Validation activity');
        await activityForm.locator('textarea[name="description"]').fill('Keep this description.');
        await activityForm.locator('input[name="amount"]').fill('12.50');
        const activityCurrency = activityForm.locator('select[name="currency"]');
        await activityCurrency.locator('option[value="USD"]').waitFor({ state: 'attached' });
        await activityForm.getByRole('button', { name: 'Add activity', exact: true }).click();
        await assertInline(activityCurrency, 'Enter both an amount and a currency for an activity cost.');
        assert.equal(await activityForm.locator('textarea[name="description"]').inputValue(), 'Keep this description.');
        await activityCurrency.selectOption('USD');
        const [savedActivity] = await Promise.all([
          authorPage.waitForResponse(result => result.url() === webOrigin + '/api/itineraries/' + trip.id + '/days/' + day.id + '/activities' && result.request().method() === 'POST'),
          activityForm.getByRole('button', { name: 'Add activity', exact: true }).click()
        ]);
        assert.equal(savedActivity.status(), 201);
        console.log('GEN-02 planner validation passed: nested cost feedback and real activity creation');

        // ACC-10 / ITN-21: use a real public itinerary and a fresh guest context.
        const publishTrip = await authorPage.request.patch(webOrigin + '/api/itineraries/' + trip.id, {
          headers: { Origin: webOrigin }, data: { visibility: 'Public' }
        });
        assert.equal(publishTrip.status(), 200);
        const publicPath = '/itineraries/public/' + trip.id;
        const cloneContext = await browser.newContext();
        try {
          const clonePage = await cloneContext.newPage();
          await clonePage.goto(webOrigin + publicPath, coldRouteNavigation);
          const signInToClone = clonePage.getByRole('link', { name: 'Sign in to save a copy', exact: true });
          await signInToClone.waitFor();
          const destination = new URL(await signInToClone.getAttribute('href'), webOrigin);
          assert.equal(destination.pathname, '/account');
          assert.equal(destination.searchParams.get('returnTo'), publicPath);
          await signInToClone.click();
          await clonePage.locator('#login-email').fill('reader@example.com');
          await clonePage.locator('#login-password').fill('Reader12345');
          await clonePage.getByRole('button', { name: 'Sign in', exact: true }).click();
          await clonePage.waitForURL(webOrigin + publicPath, coldRouteNavigation);
          await clonePage.getByRole('heading', { name: 'GEN02 validation trip', exact: true }).waitFor();
          const clone = clonePage.getByRole('button', { name: 'Clone to my studio', exact: true });
          await clone.waitFor();
          const [cloned] = await Promise.all([
            clonePage.waitForResponse(result => result.url() === webOrigin + '/api/itineraries/' + trip.id + '/clone' && result.request().method() === 'POST'),
            clone.click()
          ]);
          assert.equal(cloned.status(), 201);
          const copy = await cloned.json();
          assert.notEqual(copy.id, trip.id);
          assert.equal(copy.visibility, 'Private');
          assert.ok(copy.cloneAttribution);
          await clonePage.waitForURL(webOrigin + '/itineraries/' + copy.id, coldRouteNavigation);
          console.log('ACC-10 public itinerary return passed: real guest login restores source itinerary and creates an independent private clone');
        } finally {
          await cloneContext.close();
        }


        // GEN-05: maximum-length itinerary with 60 separate city groups; keep the original clone test small.
        const longTripResponse = await authorPage.request.post(webOrigin + '/api/itineraries', {
          headers: { Origin: webOrigin, 'Idempotency-Key': crypto.randomUUID() },
          data: { title: 'GEN05 long itinerary', countryCodes: ['EG', 'GB'], startDate: stayStart }
        });
        assert.equal(longTripResponse.status(), 201);
        const longTrip = await longTripResponse.json();
        const longBase = '/api/itineraries/' + longTrip.id;
        const dayIds = [];
        for (let i = 0; i < 60; i++) {
          const added = await authorPage.request.post(webOrigin + longBase + '/days', {
            headers: { Origin: webOrigin, 'Idempotency-Key': crypto.randomUUID() },
            data: { cityId: i % 2 === 0 ? 'cairo' : 'london' }
          });
          assert.equal(added.status(), 201);
          dayIds.push((await added.json()).id);
        }
        // Real budget writes on pages 1, 2, 4 and 6; independent expected
        // EGP totals use exact synthetic fixture arithmetic (USD x 50, EUR x 100).
        const expenses = [
          { index: 0, amount: '12.34', currency: 'USD', egp: '617.00' },
          { index: 10, amount: '3.21', currency: 'USD', egp: '160.50' },
          { index: 30, amount: '10.10', currency: 'EUR', egp: '1010.00' },
          { index: 59, amount: '375', currency: 'EGP', egp: '375.00' },
        ];
        const expectedDayTotals = Array.from({length: 60}, () => '0.00');
        for (const expense of expenses) {
          const added = await authorPage.request.post(webOrigin + longBase + '/days/' + dayIds[expense.index] + '/budgets', {
            headers: { Origin: webOrigin, 'Idempotency-Key': crypto.randomUUID() },
            data: { category: 'Food', amount: expense.amount, currency: expense.currency }
          });
          assert.equal(added.status(), 201, 'GEN-05 budget fixture creation: ' + await added.text());
          const entry = await added.json();
          assert.equal(entry.dayId, dayIds[expense.index]);
          assert.equal(entry.currency, expense.currency);
          assert.equal(entry.category, 'Food');
          expectedDayTotals[expense.index] = expense.egp;
        }
        const expectedTotal = '2162.50';
        assert.equal((await authorPage.request.patch(webOrigin + longBase, {headers: {Origin: webOrigin}, data: {visibility: 'Public'}})).status(), 200);
        const longPublicPath = '/itineraries/public/' + longTrip.id;
        const longGuestContext = await browser.newContext();
        try {
          const longGuest = await longGuestContext.newPage();
          const budgetResponse = longGuest.waitForResponse(response =>
            response.url() === webOrigin + '/api' + longPublicPath + '/budget-summary' &&
            response.request().method() === 'GET');
          await longGuest.goto(webOrigin + longPublicPath, coldRouteNavigation);
          const realBudget = await budgetResponse;
          const budgetBody = await realBudget.text();
          assert.equal(realBudget.status(), 200, 'GEN-05 real public budget summary: ' + budgetBody);
          const budget = JSON.parse(budgetBody);
          assert.equal(budget.currency, 'EGP');
          assert.equal(budget.rateDate, fixtureRateDate.toISOString());
          assert.equal(budget.total, expectedTotal);
          assert.equal(budget.categories.find(item => item.category === 'Food')?.amount, expectedTotal);
          assert.deepEqual(budget.days.map(day => day.dayId), dayIds);
          assert.deepEqual(budget.days.map(day => day.total), expectedDayTotals);
          assert.deepEqual(budget.cityGroups.map(group => group.firstDayId), dayIds);
          assert.deepEqual(budget.cityGroups.map(group => group.lastDayId), dayIds);
          assert.deepEqual(budget.cityGroups.map(group => group.dayCount), Array(60).fill(1));
          assert.deepEqual(budget.cityGroups.map(group => group.cityId), Array.from({length: 60}, (_, index) => index % 2 === 0 ? 'cairo' : 'london'));
          assert.deepEqual(budget.cityGroups.map(group => group.total), expectedDayTotals);
          console.log('GEN-05 real budget summary: 60 days, 60 city groups, EGP 2162.50 exact total and fixture conversion verified');
          const dayRows = longGuest.locator('.aero-itinerary-days > li');
          const dayNav = longGuest.getByRole('navigation', { name: 'Public itinerary days pages' });
          await dayRows.first().waitFor();
          for (let page = 1; page <= 6; page++) {
            await expect(dayNav.getByRole('status')).toHaveText(new RegExp('Page ' + page + ' of 6'));
            await expect(dayRows).toHaveCount(10);
            await expect(dayRows.locator('.aero-itinerary-day-date')).toHaveText(Array.from({length: 10}, (_, i) => new RegExp('^Day ' + ((page - 1) * 10 + i + 1) + ' ·')));
            if (page < 6) await dayNav.getByRole('button', {name:'Next', exact:true}).click();
          }
          assert.ok(await dayNav.getByRole('button', {name:'Next', exact:true}).isDisabled());
          const daily = longGuest.locator('details.planner-fold').filter({has: longGuest.locator('summary').filter({hasText: /^Daily totals$/})});
          await daily.locator(':scope > summary').click();
          const dailyNav = daily.getByRole('navigation', {name:'Daily totals pages'});
          const dailyRows = daily.locator('dl.planner-ledger > div');
          await expect(dailyNav.getByRole('status')).toHaveText(/Page 1 of 6/);
          await expect(dailyRows).toHaveCount(10);
          const budgetTotal = longGuest.getByRole('heading', {name:'Trip budget', exact:true}).locator('..').locator('p.page-title');
          await budgetTotal.waitFor();
          const originalTotal = await budgetTotal.innerText();
          assert.equal(originalTotal, 'EGP ' + expectedTotal);
          async function assertLedgerPage(rows, nav, pageNumber, dailyLedger) {
            const first = (pageNumber - 1) * 10;
            await expect(nav.getByRole('status')).toHaveText(new RegExp('Page ' + pageNumber + ' of 6'));
            await expect(rows).toHaveCount(10);
            await expect(rows.locator('dd')).toHaveText(expectedDayTotals.slice(first, first + 10).map(value => 'EGP ' + value));
            if (dailyLedger) await expect(rows.locator('dt')).toHaveText(budget.days.slice(first, first + 10).map(day => day.date));
            else {
              const dates = await rows.locator('dt small').allTextContents();
              assert.deepEqual(dates, budget.cityGroups.slice(first, first + 10).map(group => group.checkInDate + ' – ' + group.checkOutDate));
            }
            await expect(budgetTotal).toHaveText('EGP ' + expectedTotal);
          }
          await assertLedgerPage(dailyRows, dailyNav, 1, true);
          const firstDailyDate = await dailyRows.first().locator('dt').innerText();
          await dailyNav.getByRole('button', {name:'Next', exact:true}).click();
          await expect(dailyNav.getByRole('status')).toHaveText(/Page 2 of 6/);
          await expect(dailyRows).toHaveCount(10);
          await expect(dailyRows.first().locator('dt')).not.toHaveText(firstDailyDate);
          await assertLedgerPage(dailyRows, dailyNav, 2, true);
          await expect(budgetTotal).toHaveText(originalTotal);
          const cityStays = longGuest.locator('details.planner-fold').filter({has: longGuest.locator('summary').filter({hasText: /^City stays$/})});
          const cityNav = cityStays.getByRole('navigation', {name:'City stays pages'});
          await expect(cityNav.getByRole('status')).toHaveText(/Page 1 of 6/);
          const cityRows = cityStays.locator('dl.planner-ledger > div');
          await expect(cityRows).toHaveCount(10);
          await assertLedgerPage(cityRows, cityNav, 1, false);
          await cityNav.getByRole('button', {name:'Next', exact:true}).click();
          await expect(cityNav.getByRole('status')).toHaveText(/Page 2 of 6/);
          await expect(cityStays.locator('dl.planner-ledger > div')).toHaveCount(10);
          await expect(dailyNav.getByRole('status')).toHaveText(/Page 2 of 6/);
          await expect(dayNav.getByRole('status')).toHaveText(/Page 6 of 6/);
          await expect(budgetTotal).toHaveText(originalTotal);
          await assertLedgerPage(cityRows, cityNav, 2, false);
          // Walk the remaining pages independently: every row and total must
          // equal the real API result, with no change to the other ledger.
          for (let ledgerPage = 3; ledgerPage <= 6; ledgerPage++) {
            await dailyNav.getByRole('button', {name:'Next', exact:true}).click();
            await assertLedgerPage(dailyRows, dailyNav, ledgerPage, true);
            await expect(cityNav.getByRole('status')).toHaveText(new RegExp('Page ' + (ledgerPage - 1) + ' of 6'));
            await cityNav.getByRole('button', {name:'Next', exact:true}).click();
            await assertLedgerPage(cityRows, cityNav, ledgerPage, false);
            await expect(dailyNav.getByRole('status')).toHaveText(new RegExp('Page ' + ledgerPage + ' of 6'));
          }
          await expect(dailyNav.getByRole('button', {name:'Next', exact:true})).toBeDisabled();
          await expect(cityNav.getByRole('button', {name:'Next', exact:true})).toBeDisabled();
          await expect(dayNav.getByRole('status')).toHaveText(/Page 6 of 6/);
          await expect(budgetTotal).toHaveText(originalTotal);
          console.log('GEN-05 public itinerary and budget UI: all six pages of each ledger and exact EGP 2162.50 total verified');
        } finally { await longGuestContext.close(); }
        await authorPage.goto(webOrigin + '/itineraries/' + longTrip.id, coldRouteNavigation);
        const strip = authorPage.getByRole('region', {name:'Itinerary days', exact:true});
        const dayControls = strip.locator('[data-day-select]');
        await expect(dayControls).toHaveCount(60);
        // The implicit label wraps the select, so its text also contains the
        // option labels. Locate the exact label's span and then its native
        // select; do not match the combined label text.
        const jumpLabel = strip.locator('label').filter({
          has: authorPage.locator('span.sr-only').filter({hasText: /^Jump to a day$/})
        });
        await expect(jumpLabel).toHaveCount(1);
        const dayPicker = jumpLabel.locator('select');
        await expect(dayPicker).toBeVisible();
        await expect(dayPicker).toBeEnabled();
        await expect(dayPicker.locator('option')).toHaveCount(60);
        assert.deepEqual(await dayPicker.locator('option').evaluateAll(options => options.map(option => option.value)), dayIds);
        await dayPicker.selectOption({value: dayIds[59]});
        await expect(dayPicker).toHaveValue(dayIds[59]);
        await expect(dayControls.nth(59)).toHaveAttribute('aria-current', 'date');
        await expect(strip.locator('[data-day-select][aria-current="date"]')).toHaveCount(1);
        await expect(dayControls).toHaveCount(60);
        console.log('GEN-05 long itinerary paging passed: sixty days, six ten-row pages, independent daily/group ledgers, unchanged totals and all sixty filmstrip controls');

        // GEN-05: synthetic report transport responses isolate pagination and draft retention.
        // Existing real moderation tests separately verify owning-domain actions.
        const reportPage = await moderator.context().newPage();
        try {
          const targetId = new mongoose.Types.ObjectId().toHexString();
          const reporterId = new mongoose.Types.ObjectId().toHexString();
          const targetReports = Array.from({length: 21}, (_, i) => ({
            id: new mongoose.Types.ObjectId().toHexString(), reporterId, targetKind: 'Post', targetId,
            reason: 'GEN05 target report ' + (i + 1), status: 'Open', resolution: null,
            createdAt: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(), resolvedAt: null
          }));
          await reportPage.route(url => url.pathname === '/api/admin/reports' && url.searchParams.get('targetId') === targetId, async route => {
            const query = new URL(route.request().url()).searchParams;
            const page = Number(query.get('page'));
            const rows = query.get('status') === 'Open' ? targetReports : [];
            await route.fulfill({status: 200, json: {items: rows.slice((page - 1) * 10, page * 10), page, pageSize: 10, total: rows.length}});
          });
          await reportPage.route(webOrigin + '/api/admin/content/Post/' + targetId, route => route.fulfill({
            status: 200, json: {targetKind: 'Post', targetId, author: {id: reporterId, name:'GEN05 author'}, plainText:'Pagination evidence fixture', media:[], moderationState:'Visible', reportIds:targetReports.map(row => row.id)}
          }));
          await reportPage.goto(webOrigin + '/admin/moderation/Post/' + targetId, coldRouteNavigation);
          const reportNav = reportPage.getByRole('navigation', {name:'Target reports pages'});
          await expect(reportNav.getByRole('status')).toHaveText(/Page 1 of 3/);
          const visibleReports = reportPage.locator('.evidence-report:visible');
          await expect(visibleReports).toHaveCount(10);
          await visibleReports.first().getByLabel('Resolution reason', {exact:true}).fill('Retain draft across pages');
          await reportNav.getByRole('button', {name:'Next', exact:true}).click();
          await expect(reportNav.getByRole('status')).toHaveText(/Page 2 of 3/);
          await expect(visibleReports).toHaveCount(10);
          await expect(visibleReports.first()).toContainText('GEN05 target report 11');
          await reportNav.getByRole('button', {name:'Next', exact:true}).click();
          await expect(reportNav.getByRole('status')).toHaveText(/Page 3 of 3/);
          await expect(visibleReports).toHaveCount(1);
          await expect(visibleReports.first()).toContainText('GEN05 target report 21');
          await reportNav.getByRole('button', {name:'Previous', exact:true}).click();
          await expect(reportNav.getByRole('status')).toHaveText(/Page 2 of 3/);
          await reportNav.getByRole('button', {name:'Previous', exact:true}).click();
          await expect(reportNav.getByRole('status')).toHaveText(/Page 1 of 3/);
          await expect(visibleReports).toHaveCount(10);
          await expect(visibleReports.first().getByLabel('Resolution reason', {exact:true})).toHaveValue('Retain draft across pages');
          console.log('GEN-05 target report paging passed: 21 reports, 10/10/1 display and draft retention (synthetic read responses)');
        } finally { await reportPage.close(); }

        const storyId = await createStory('GEN02 media regression', [], 'Draft');
        await authorPage.goto(webOrigin + '/posts/' + storyId + '/edit', coldRouteNavigation);
        const imageField = authorPage.locator('#story-image');
        await imageField.setInputFiles({ name: 'invalid.png', mimeType: 'image/png', buffer: Buffer.from('not an image') });
        const upload = authorPage.getByRole('button', { name: 'Upload image', exact: true });
        const [invalidImage] = await Promise.all([
          authorPage.waitForResponse(result => result.url() === webOrigin + '/api/posts/' + storyId + '/images' && result.request().method() === 'POST'),
          upload.click()
        ]);
        assert.equal(invalidImage.status(), 415);
        const imageError = await invalidImage.json();
        assert.equal(imageError.code, 'IMAGE_TYPE_UNSUPPORTED');
        await assertInline(imageField, imageError.message);
        const validImage = await sharp({ create: { width: 12, height: 8, channels: 3, background: '#236d66' } }).png().toBuffer();
        await imageField.setInputFiles({ name: 'valid.png', mimeType: 'image/png', buffer: validImage });
        const [uploadedImage] = await Promise.all([
          authorPage.waitForResponse(result => result.url() === webOrigin + '/api/posts/' + storyId + '/images' && result.request().method() === 'POST'),
          upload.click()
        ]);
        assert.equal(uploadedImage.status(), 201);
        await authorPage.getByText('Image added.', { exact: true }).waitFor();
        console.log('GEN-02 community image validation passed: actual unsupported image rejection and recovery');
      } finally {
        await authorPage.close();
      }

      const recoveryContext = await browser.newContext();
      try {
        const recoveryPage = await recoveryContext.newPage();
        await recoveryPage.goto(webOrigin + '/account/forgot-password', coldRouteNavigation);
        const recoveryEmail = recoveryPage.locator('input[name="email"]');
        await recoveryEmail.fill('gen02@example');
        assert.ok(await recoveryEmail.evaluate(input => input.validity.valid), 'native email input accepts a single-label domain');
        const [invalidEmail] = await Promise.all([
          recoveryPage.waitForResponse(result => result.url() === webOrigin + '/api/auth/forgot-password' && result.request().method() === 'POST'),
          recoveryPage.getByRole('button', { name: 'Request reset link', exact: true }).click()
        ]);
        assert.equal(invalidEmail.status(), 400);
        const emailError = (await invalidEmail.json()).fieldErrors.find(error => error.field === 'email');
        assert.ok(emailError?.message);
        await assertInline(recoveryEmail, emailError.message);
        assert.equal(await recoveryEmail.inputValue(), 'gen02@example');

        // Bypass native constraints only in this test to exercise the authoritative reset DTO.
        // The synthetic token cannot reset any account. No external email is sent.
        await recoveryPage.goto(webOrigin + '/reset-password?token=' + 'a'.repeat(43), coldRouteNavigation);
        const resetForm = recoveryPage.locator('form');
        await resetForm.evaluate(form => { form.noValidate = true; });
        const resetPassword = resetForm.locator('input[name="newPassword"]');
        await resetPassword.fill('short1');
        const [invalidReset] = await Promise.all([
          recoveryPage.waitForResponse(result => result.url() === webOrigin + '/api/auth/reset-password' && result.request().method() === 'POST'),
          recoveryPage.getByRole('button', { name: 'Reset password', exact: true }).click()
        ]);
        assert.equal(invalidReset.status(), 400);
        const passwordError = (await invalidReset.json()).fieldErrors.find(error => error.field === 'newPassword');
        assert.ok(passwordError?.message);
        await assertInline(resetPassword, passwordError.message);
        console.log('GEN-02 recovery validation passed: real forgot-password and reset-password DTO feedback (no external email delivery)');
      } finally {
        await recoveryContext.close();
      }

    } finally {
      await hotelContext.close();
      await hotelPage.close();
    }
  }

  console.log('Browser smoke passed: real reference seed, registration/login/me, secure HttpOnly cookies, refresh rotation, logout, origin rejection, empty JS credential storage and mobile layout');
  const { verifyReleaseRemediation } = await import('./test-browser-release-remediation.mjs');
  await verifyReleaseRemediation({ browser, connection, database, webOrigin, env, runtimeDirectory });
  const { verifyJourneyStudio } = await import('./test-browser-journey-studio.mjs');
  await verifyJourneyStudio({ browser, connection, database, webOrigin, env });
  const { verifyCommunity } = await import('./test-browser-community.mjs');
  await verifyCommunity({ browser, connection, database, webOrigin, env, runtimeDirectory });
  const { verifyFlights } = await import('./test-browser-flights.mjs');
  await verifyFlights({ browser, connection, database, webOrigin, env, runtimeDirectory });
} catch (error) {
  console.error(logs.join('').slice(-7000)); throw error;
} finally {
  if (browser) await browser.close(); await stop(web); await stop(api);
  if (connection) await connection.close(); await database.server.stop();
  await rm(runtimeDirectory, { recursive: true, force: true });
}
