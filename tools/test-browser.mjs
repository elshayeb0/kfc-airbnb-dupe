import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import mongoose from 'mongoose';
import { chromium } from '@playwright/test';
import { JwtService } from '@nestjs/jwt';
import { startTestDatabase, testEnvironment } from '../apps/api/test/helpers.mjs';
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
  const apiPort = await freePort(), webPort = await freePort();
  const apiOrigin = `http://localhost:${apiPort}`, webOrigin = `http://localhost:${webPort}`;
  const env = { ...process.env, ...testEnvironment(database), API_PORT: String(apiPort), API_ORIGIN: apiOrigin, WEB_ORIGIN: webOrigin };
  api = spawn(process.execPath, [resolve('apps/api/dist/main.js')], { cwd: runtimeDirectory, env, stdio: ['ignore', 'pipe', 'pipe'] }); capture(api);
  await waitFor(`${apiOrigin}/api/health/ready`, api);
  web = spawn(process.execPath, [resolve('node_modules/next/dist/bin/next'), 'dev', '--hostname', 'localhost', '--port', String(webPort)], { cwd: resolve('apps/web'), env: { ...process.env, NODE_ENV: 'development', API_INTERNAL_URL: apiOrigin }, stdio: ['ignore', 'pipe', 'pipe'] }); capture(web);
  await waitFor(webOrigin, web);
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext(); const page = await context.newPage();
  await page.goto(webOrigin);
  await page.getByText('Egypt', { exact: true }).waitFor();
  console.log('Browser smoke: reference data loaded');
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
  await page.getByText('Signed in as', { exact: false }).waitFor();
  console.log('Browser smoke: sign-in passed');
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
  await page.reload(); await page.getByText('Signed in as', { exact: false }).waitFor();
  console.log('Browser smoke: expired-access refresh passed under StrictMode');
  const hostile = await fetch(`${apiOrigin}/api/auth/logout`, { method: 'POST', headers: { Origin: 'https://hostile.example', 'Content-Type': 'application/json' }, body: '{}' }); assert.equal(hostile.status, 403);
  const second = await context.newPage(); await second.goto(webOrigin); await second.getByText('Signed in as', { exact: false }).waitFor();
  const activeCookies = await context.cookies();
  const activeAccess = activeCookies.find(cookie => cookie.name === '__Host-travel_access'); assert.ok(activeAccess);
  await context.addCookies([{ ...activeAccess, value: expired }]);
  await Promise.all([page.reload(), second.getByRole('button', { name: 'Sign out', exact: true }).click()]);
  await second.getByText('Not signed in', { exact: true }).waitFor();
  assert.equal((await context.request.get(`${webOrigin}/api/auth/me`)).status(), 401);
  await page.reload(); await page.getByText('Not signed in', { exact: true }).waitFor();
  console.log('Browser smoke: concurrent refresh/logout passed');
  // A stale signed-out tab can sign in as another user while the current tab refreshes.
  await second.locator('#register-name').fill('Second Traveller');
  await second.locator('#register-email').fill('second@example.com');
  await second.locator('#register-password').fill('Second12345');
  await second.locator('#register-consent').check();
  await second.getByRole('button', { name: 'Register', exact: true }).click();
  await second.getByText('Account created for Second Traveller.', { exact: false }).waitFor();
  await second.locator('#login-email').fill('second@example.com'); await second.locator('#login-password').fill('Second12345');
  await page.locator('#login-email').fill('browser@example.com'); await page.locator('#login-password').fill('Browser12345');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click(); await page.getByText('Signed in as', { exact: false }).waitFor();
  const latest = await context.cookies(); const currentAccess = latest.find(cookie => cookie.name === '__Host-travel_access'); assert.ok(currentAccess);
  const latestSession = await connection.collection('authSessions').findOne({ userId: storedSession.userId, revokedAt: null }); assert.ok(latestSession);
  const expiredCurrent = await jwt.signAsync({ sub: latestSession.userId.toString(), sid: latestSession._id.toString() }, { algorithm: 'HS256', expiresIn: -1, issuer: 'giu-airbnb', audience: 'giu-airbnb-web' });
  await context.addCookies([{ ...currentAccess, value: expiredCurrent }]);
  await Promise.all([page.reload(), second.getByRole('button', { name: 'Sign in', exact: true }).click()]);
  await second.getByText('Signed in as', { exact: false }).waitFor();
  assert.equal((await (await context.request.get(`${webOrigin}/api/auth/me`)).json()).name, 'Second Traveller');
  await page.reload(); await page.getByText('Second Traveller', { exact: true }).waitFor();
  await second.getByRole('button', { name: 'Sign out', exact: true }).click();
  await second.getByText('Not signed in', { exact: true }).waitFor();
  await page.reload(); await page.getByText('Not signed in', { exact: true }).waitFor();
  console.log('Browser smoke: concurrent refresh/sign-in passed');
  // BLG-02/08/09: a guest browses travel stories created through the real API.
  const apiHeaders = { 'Content-Type': 'application/json', Origin: webOrigin };
  const storyRegistration = await fetch(`${apiOrigin}/api/auth/register`, { method: 'POST', headers: apiHeaders, body: JSON.stringify({ name: 'Story Author', email: 'story@example.com', password: 'Story12345', consent: true }) });
  assert.equal(storyRegistration.status, 201);
  const storyLogin = await fetch(`${apiOrigin}/api/auth/login`, { method: 'POST', headers: apiHeaders, body: JSON.stringify({ email: 'story@example.com', password: 'Story12345' }) });
  assert.equal(storyLogin.status, 200);
  const storyCookie = storyLogin.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  async function createStory(title, tags, publicationStatus) {
    const response = await fetch(`${apiOrigin}/api/posts`, {
      method: 'POST', headers: { ...apiHeaders, Cookie: storyCookie, 'Idempotency-Key': `browser-${title}` },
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
  await guest.getByRole('link', { name: 'Travel stories', exact: false }).click();
  await guest.waitForURL(`${webOrigin}/posts`);
  await guest.getByRole('heading', { name: 'Travel stories', exact: true }).waitFor();
  await guest.getByRole('link', { name: 'Nile sunrise', exact: true }).waitFor();
  await guest.getByRole('link', { name: 'Alps hike', exact: true }).waitFor();
  assert.equal(await guest.getByText('Secret plans').count(), 0);
  console.log('Browser smoke: guest feed lists published stories only');
  await guest.getByRole('searchbox', { name: 'Search stories' }).fill('nile');
  await guest.getByRole('button', { name: 'Search', exact: true }).click();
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
  await author.goto(webOrigin);
  await author.locator('#login-email').fill('story@example.com');
  await author.locator('#login-password').fill('Story12345');
  await author.getByRole('button', { name: 'Sign in', exact: true }).click();
  await author.getByText('Signed in as', { exact: false }).waitFor();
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
  await reader.goto(webOrigin);
  await reader.locator('#login-email').fill('reader@example.com');
  await reader.locator('#login-password').fill('Reader12345');
  await reader.getByRole('button', { name: 'Sign in', exact: true }).click();
  await reader.getByText('Signed in as', { exact: false }).waitFor();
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
  await reader.getByText('Thread comment 10', { exact: true }).waitFor();
  assert.equal(await reader.getByText('Thread comment 11', { exact: true }).count(), 0);
  await reader.getByRole('button', { name: 'Load more comments', exact: true }).click();
  await reader.getByText('Thread comment 12', { exact: true }).waitFor();
  assert.equal(await reader.getByRole('button', { name: 'Load more comments', exact: true }).count(), 0);
  const othersComment = await (await browser.newContext()).newPage();
  await othersComment.goto(webOrigin);
  await othersComment.locator('#login-email').fill('story@example.com');
  await othersComment.locator('#login-password').fill('Story12345');
  await othersComment.getByRole('button', { name: 'Sign in', exact: true }).click();
  await othersComment.getByText('Signed in as', { exact: false }).waitFor();
  await othersComment.goto(`${webOrigin}/posts/${busyId}`);
  const firstThread = othersComment.locator('li', { hasText: 'Thread comment 01' });
  assert.equal(await firstThread.getByRole('button', { name: 'Edit comment', exact: true }).count(), 0);
  await firstThread.getByRole('button', { name: 'Report comment', exact: true }).click();
  await othersComment.getByLabel('Reason', { exact: true }).fill('Off topic');
  await othersComment.getByRole('button', { name: 'Send report', exact: true }).click();
  await othersComment.getByText('Reported. Thank you.', { exact: true }).waitFor();
  console.log('Browser smoke: Load more shows later comments, and other users\' comments can be reported but not edited');
  await reader.setViewportSize({ width: 390, height: 844 });
  await reader.goto(`${webOrigin}/posts/${busyId}`);
  await reader.getByRole('button', { name: 'Post comment', exact: true }).waitFor();
  assert.ok(await reader.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  console.log('Browser smoke: the post page with interactions fits a phone');

  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  console.log('Browser smoke passed: real reference seed, registration/login/me, secure HttpOnly cookies, refresh rotation, logout, origin rejection, empty JS credential storage and mobile layout');
} catch (error) {
  console.error(logs.join('').slice(-7000)); throw error;
} finally {
  if (browser) await browser.close(); await stop(web); await stop(api);
  if (connection) await connection.close(); await database.server.stop();
  await rm(runtimeDirectory, { recursive: true, force: true });
}
