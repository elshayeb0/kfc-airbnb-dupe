import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { expect } from '@playwright/test';
import sharp from 'sharp';
import { Types } from 'mongoose';
import { readConfig } from '../apps/api/dist/platform/config.js';

/**
 * Issue #84 (M2 QA): Community publishing and interactions in a real browser against the real API.
 * BLG-01..10, BLG-12, BLG-13, GEN-02, GEN-04, GEN-05, GEN-09, GEN-10, GEN-14, ACC-10 and ACC-11 checks.
 * Every fixture lives in the disposable test database created by tools/test-browser.mjs.
 */
export async function verifyCommunity({ browser, connection, database, webOrigin, env, runtimeDirectory }) {
  assert.match(database.databaseName, /^giu_airbnb_test_[a-f0-9]{32}$/);
  assert.equal(connection.name, database.databaseName);
  const config = readConfig(env);
  assert.equal(config.environment, 'test');
  assert.equal(config.database.name, database.databaseName);

  const check = expect.configure({ timeout: 20000 });
  const contexts = [];
  const failures = [];
  const password = 'CommunityFixture12345';
  const suffix = randomUUID().slice(0, 8);
  const email = role => 'community-' + role + '-' + suffix + '@example.com';
  const button = (scope, name) => scope.getByRole('button', { name, exact: true });
  const link = (scope, name) => scope.getByRole('link', { name, exact: true });
  const heading = (scope, name) => scope.getByRole('heading', { name, exact: true });
  const url = path => webOrigin + path;
  const apiUrl = path => url('/api' + path);

  async function context() {
    const ctx = await browser.newContext({ reducedMotion: 'reduce' });
    contexts.push(ctx);
    return ctx;
  }
  async function send(ctx, method, path, data) {
    return ctx.request.fetch(apiUrl(path), {
      method,
      headers: { Origin: webOrigin, 'Idempotency-Key': randomUUID() },
      ...(data === undefined ? {} : { data })
    });
  }
  async function request(ctx, method, path, data, expected) {
    const response = await send(ctx, method, path, data);
    assert.equal(response.status(), expected, method + ' ' + path + ': ' + await response.text());
    return expected === 204 ? null : response.json();
  }
  /** A fresh signed-in traveller per role keeps stories, likes and author pages independent. */
  async function traveller(role) {
    const ctx = await context();
    const name = 'Community ' + role + ' ' + suffix;
    const user = await request(ctx, 'POST', '/auth/register', { name, email: email(role), password, consent: true }, 201);
    await request(ctx, 'POST', '/auth/login', { email: email(role), password }, 200);
    return { ctx, user, name };
  }
  async function story(ctx, title, tags = [], publicationStatus = 'Published') {
    const created = await request(ctx, 'POST', '/posts', { title, body: 'Story of ' + title + '.', tags, publicationStatus }, 201);
    return created.summary.id;
  }
  async function readStory(ctx, id) {
    return request(ctx, 'GET', '/posts/' + id, undefined, 200);
  }
  async function run(name, action) {
    try {
      await action();
      console.log('PASS: community ' + name);
    } catch (error) {
      console.error('FAIL: community ' + name, error);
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
  /** Resolves with the matching API response triggered by the action. */
  async function responseTo(page, method, path, action) {
    const [response] = await Promise.all([
      page.waitForResponse(r => r.request().method() === method && r.url().split('?')[0] === apiUrl(path), { timeout: 30000 }),
      action()
    ]);
    return response;
  }
  let adminContext = null;
  /** One seeded administrator for every moderation scenario, created by the real seed command. */
  async function administrator() {
    if (adminContext !== null) return adminContext;
    execFileSync(process.execPath, [resolve('apps/api/dist/setup/seed-admin.js')], {
      cwd: runtimeDirectory, env: { ...env, ADMIN_EMAIL: email('admin'), ADMIN_PASSWORD: password }, stdio: 'ignore'
    });
    const ctx = await context();
    await request(ctx, 'POST', '/auth/login', { email: email('admin'), password }, 200);
    adminContext = ctx;
    return ctx;
  }
  const cardTitles = scope => scope.locator('.post-grid h3').allTextContents();

  try {
    await run('BLG-01 / BLG-02 / BLG-03 a draft stays private until it is published', async () => {
      const { ctx, name } = await traveller('publisher');
      const guest = await context();
      const title = 'Siwa café – واحة ' + suffix;
      let id = '';
      await pageFor(ctx, '/posts/new', async page => {
        // An empty body is refused at its field and the other typed values stay.
        await page.getByLabel('Title', { exact: true }).fill(title);
        await page.getByLabel('Tags', { exact: true }).fill('Oasis');
        await button(page, 'Save as draft').click();
        await check(page.locator('#post-body-error')).toHaveText('Write your story');
        assert.equal(await page.getByLabel('Title', { exact: true }).inputValue(), title);
        assert.equal(await page.getByLabel('Tags', { exact: true }).inputValue(), 'Oasis');
        await page.getByLabel('Story', { exact: true }).fill('First paragraph.\n\n<b>Second</b> paragraph.');
        await button(page, 'Save as draft').click();
        await page.waitForURL(/\/posts\/[a-f0-9]{24}$/, { timeout: 60000 });
        id = page.url().split('/').at(-1);
        await check(page.getByText('Draft: only you can see this story.', { exact: true })).toBeVisible();
      });
      await request(guest, 'GET', '/posts/' + id, undefined, 404);
      assert.equal((await request(guest, 'GET', '/posts?keyword=' + encodeURIComponent(title), undefined, 200)).total, 0);
      await pageFor(ctx, '/posts/mine', async page => {
        const card = page.locator('.post-card').filter({ hasText: title });
        await check(card.locator('.status-badge')).toHaveText('Draft');
      });
      await pageFor(ctx, '/posts/' + id + '/edit', async page => {
        await button(page, 'Publish').click();
        await page.waitForURL(url('/posts/' + id), { timeout: 60000 });
        await check(page.getByText('Draft: only you can see this story.', { exact: true })).toHaveCount(0);
      });
      await pageFor(guest, '/posts/' + id, async page => {
        await check(heading(page, title)).toBeVisible();
        const meta = page.locator('.community-story-header .post-meta');
        await check(meta).toContainText('By ' + name);
        await check(meta.locator('time')).toHaveCount(1);
        await check(link(page, '#oasis')).toBeVisible();
        // Paragraph breaks are kept, and markup typed by the author is shown as text.
        assert.deepEqual(await page.locator('.post-body p').allTextContents(), ['First paragraph.', '<b>Second</b> paragraph.']);
      });
    });

    await run('BLG-08 tag limits, editing and exact tag pages', async () => {
      const { ctx } = await traveller('tagger');
      const oldTag = 'old' + suffix;
      const newTag = 'new' + suffix;
      const title = 'Tagged story ' + suffix;
      const id = await story(ctx, title, [oldTag]);
      await pageFor(ctx, '/posts/' + id + '/edit', async page => {
        const tags = page.getByLabel('Tags', { exact: true });
        for (const invalid of ['one, two, three, four, five, six', 'x'.repeat(31)]) {
          await tags.fill(invalid);
          const refused = await responseTo(page, 'PATCH', '/posts/' + id, () => button(page, 'Publish').click());
          assert.equal(refused.status(), 400);
          await check(page.locator('#post-tags-error')).toBeVisible();
          assert.equal(await tags.inputValue(), invalid);
        }
        await tags.fill('One, two, three, ' + newTag.toUpperCase() + ', ' + 'y'.repeat(30));
        await button(page, 'Publish').click();
        await page.waitForURL(url('/posts/' + id), { timeout: 60000 });
        await check(page.locator('.tag-link')).toHaveCount(5);
        await link(page, '#' + newTag).click();
        await page.waitForURL(url('/tags/' + newTag), { timeout: 60000 });
        await check(link(page, title)).toBeVisible();
      });
      await pageFor(await context(), '/tags/' + oldTag, async page => {
        await check(page.getByText('No stories yet for #' + oldTag + '.', { exact: true })).toBeVisible();
      });
    });

    await run('BLG-02 / BLG-09 / GEN-05 search by title, tag and author, ranking, 10/11 paging and no results', async () => {
      const { ctx, name } = await traveller('ranked');
      const { ctx: fan } = await traveller('fan');
      const word = 'rank' + suffix;
      const ids = [];
      for (let i = 1; i <= 11; i += 1) ids.push(await story(ctx, 'Story ' + String(i).padStart(2, '0') + ' ' + word, i === 4 ? ['only' + suffix] : []));
      await story(ctx, 'Draft ' + word, [], 'Draft');
      // Story 03 scores 2 (like + comment), story 01 scores 1; the rest tie at 0 and fall back to newest first.
      await request(fan, 'POST', '/posts/' + ids[2] + '/like', undefined, 200);
      await request(fan, 'POST', '/posts/' + ids[2] + '/comments', { body: 'Great' }, 201);
      await request(fan, 'POST', '/posts/' + ids[0] + '/like', undefined, 200);
      const ranked = ['03', '01', '11', '10', '09', '08', '07', '06', '05', '04', '02'].map(n => 'Story ' + n + ' ' + word);
      await pageFor(await context(), '/posts', async page => {
        const search = page.getByRole('searchbox', { name: 'Search stories' });
        const count = page.locator('.result-count');
        await search.fill(word.toUpperCase());
        await button(page, 'Search stories').click();
        await check(count).toHaveText('11 stories · Page 1 of 2');
        assert.deepEqual(await cardTitles(page), ranked.slice(0, 10));
        const pages = page.getByRole('navigation', { name: 'Story pages' });
        await button(pages, 'Next').click();
        await check(count).toHaveText('11 stories · Page 2 of 2');
        assert.deepEqual(await cardTitles(page), ranked.slice(10));
        await check(button(pages, 'Next')).toBeDisabled();

        await search.fill(name);
        await button(page, 'Search stories').click();
        await check(count).toHaveText('11 stories · Page 1 of 2');
        await search.fill('only' + suffix);
        await button(page, 'Search stories').click();
        await check(count).toHaveText('1 story · Page 1 of 1');
        const card = page.locator('.post-card');
        await check(card).toContainText('By ' + name);
        await check(card.locator('time')).toHaveCount(1);
        await check(card.locator('.post-excerpt')).toContainText('Story of ' + ranked[9]);
        await search.fill('nothing.*' + suffix);
        await button(page, 'Search stories').click();
        await check(page.getByText('No stories match “nothing.*' + suffix + '”.', { exact: true })).toBeVisible();
      });
    });

    await run('BLG-04 / BLG-06 unpublishing keeps interactions and first date; only the author edits or deletes', async () => {
      const { ctx } = await traveller('owner');
      const { ctx: stranger } = await traveller('stranger');
      const title = 'Owned story ' + suffix;
      const id = await story(ctx, title);
      await request(stranger, 'POST', '/posts/' + id + '/like', undefined, 200);
      await request(stranger, 'POST', '/posts/' + id + '/comments', { body: 'Kept through unpublishing' }, 201);
      const before = (await readStory(ctx, id)).summary;
      await pageFor(stranger, '/posts/' + id, async page => {
        await check(heading(page, title)).toBeVisible();
        await check(link(page, 'Edit')).toHaveCount(0);
        await check(button(page, 'Delete story')).toHaveCount(0);
      });
      await pageFor(stranger, '/posts/' + id + '/edit', async page => {
        await check(heading(page, 'Post not found')).toBeVisible();
      });
      await request(stranger, 'PATCH', '/posts/' + id, { title: 'Taken over' }, 404);
      await request(stranger, 'DELETE', '/posts/' + id, { confirmed: true }, 404);

      await pageFor(ctx, '/posts/' + id + '/edit', async page => {
        await button(page, 'Save as draft').click();
        await page.waitForURL(url('/posts/' + id), { timeout: 60000 });
        await check(page.getByText('Draft: only you can see this story.', { exact: true })).toBeVisible();
      });
      await request(stranger, 'GET', '/posts/' + id, undefined, 404);
      await request(stranger, 'POST', '/posts/' + id + '/comments', { body: 'Too late' }, 404);
      await pageFor(ctx, '/posts/' + id + '/edit', async page => {
        await button(page, 'Publish').click();
        await page.waitForURL(url('/posts/' + id), { timeout: 60000 });
        await check(page.getByText('Kept through unpublishing', { exact: true })).toBeVisible();
      });
      const after = (await readStory(ctx, id)).summary;
      assert.deepEqual([after.publishedAt, after.likeCount, after.commentCount, after.title], [before.publishedAt, 1, 1, title]);

      await pageFor(ctx, '/posts/' + id, async page => {
        await button(page, 'Delete story').click();
        const dialog = page.getByRole('dialog', { name: 'Delete story?' });
        await button(dialog, 'Cancel').click();
        await check(dialog).toBeHidden();
        await request(ctx, 'GET', '/posts/' + id, undefined, 200);
        await button(page, 'Delete story').click();
        const deleted = await responseTo(page, 'DELETE', '/posts/' + id, () => button(dialog, 'Delete permanently').click());
        assert.equal(deleted.status(), 204);
        await page.waitForURL(url('/posts/mine'), { timeout: 60000 });
      });
      await request(ctx, 'GET', '/posts/' + id, undefined, 404);
    });

    await run('BLG-06 / ACC-10 guest sign-in returns to the story; one like per traveller', async () => {
      const { ctx } = await traveller('liked');
      await traveller('returning');
      const { ctx: second } = await traveller('second');
      const title = 'Liked story ' + suffix;
      const id = await story(ctx, title);
      await pageFor(await context(), '/posts/' + id, async page => {
        await check(button(page, 'Like')).toHaveCount(0);
        await page.locator('.comments').getByRole('link', { name: 'Sign in', exact: true }).click();
        await page.locator('#login-email').fill(email('returning'));
        await page.locator('#login-password').fill(password);
        await button(page, 'Sign in').click();
        await page.waitForURL(url('/posts/' + id), { timeout: 60000 });
        await button(page, 'Like').click();
        await check(page.getByText('1 like', { exact: true })).toBeVisible();
        await page.reload();
        await check(button(page, 'Like')).toHaveAttribute('aria-pressed', 'true');
        // Liking again from another tab or client never adds a second like.
        assert.equal((await request(page.context(), 'POST', '/posts/' + id + '/like', undefined, 200)).likeCount, 1);
        assert.equal((await request(second, 'POST', '/posts/' + id + '/like', undefined, 200)).likeCount, 2);
        await button(page, 'Like').click();
        await check(page.getByText('1 like', { exact: true })).toBeVisible();
        await check(button(page, 'Like')).toHaveAttribute('aria-pressed', 'false');
      });
    });

    await run('BLG-05 / BLG-07 comment limits, chronological order and own-comment rules', async () => {
      const { ctx } = await traveller('host');
      const { ctx: writer } = await traveller('writer');
      const id = await story(ctx, 'Commented story ' + suffix);
      const first = await request(ctx, 'POST', '/posts/' + id + '/comments', { body: 'First by the author' }, 201);
      await pageFor(writer, '/posts/' + id, async page => {
        const field = page.getByLabel('Your comment', { exact: true });
        await field.fill('   ');
        await button(page, 'Post comment').click();
        await check(page.locator('#comment-body-error')).toBeVisible();
        // Keyboard input stops at 500 characters, and exactly 500 is accepted.
        await field.fill('z'.repeat(499));
        await field.press('End');
        await field.pressSequentially('zz');
        assert.equal((await field.inputValue()).length, 500);
        await button(page, 'Post comment').click();
        await check(page.locator('.comment-list .comment-body')).toHaveText(['First by the author', 'z'.repeat(500)]);
        const own = page.locator('.comment').nth(1);
        await button(own, 'Edit comment').click();
        await own.getByLabel('Edit your comment', { exact: true }).fill('');
        await button(own, 'Save comment').click();
        await check(own.locator('.notice.error')).toBeVisible();
        await button(own, 'Cancel').click();
        await check(own.locator('.comment-body')).toHaveText('z'.repeat(500));
        await check(button(page.locator('.comment').first(), 'Delete comment')).toHaveCount(0);
      });
      await request(writer, 'POST', '/posts/' + id + '/comments', { body: 'z'.repeat(501) }, 400);
      await request(writer, 'PATCH', '/comments/' + first.id, { body: 'Changed by someone else' }, 404);
      await request(writer, 'DELETE', '/comments/' + first.id, { confirmed: true }, 404);
      assert.equal((await readStory(ctx, id)).comments.items[0].body, 'First by the author');
    });

    await run('BLG-10 story images: size limit, five-image limit, private draft media, confirmed removal', async () => {
      const { ctx } = await traveller('photographer');
      const guest = await context();
      const id = await story(ctx, 'Photo story ' + suffix, [], 'Draft');
      const colours = ['#236d66', '#842c31', '#fff3e6', '#1f3a93', '#f4d03f', '#2c3e50'];
      const png = colour => sharp({ create: { width: 24, height: 16, channels: 3, background: colour } }).png().toBuffer();
      await pageFor(ctx, '/posts/' + id + '/edit', async page => {
        const field = page.locator('#story-image');
        const upload = async (name, buffer) => {
          await field.setInputFiles({ name, mimeType: 'image/png', buffer });
          return responseTo(page, 'POST', '/posts/' + id + '/images', () => button(page, 'Upload image').click());
        };
        // 5,000,001 bytes with a genuine PNG header is one byte over the limit.
        const tooLarge = await upload('large.png', Buffer.concat([await png(colours[0]), Buffer.alloc(5000001)]).subarray(0, 5000001));
        assert.equal(tooLarge.status(), 413);
        await check(page.locator('.community-assets').getByText((await tooLarge.json()).message, { exact: false }).first()).toBeVisible();
        for (let i = 0; i < 5; i += 1) {
          assert.equal((await upload('photo' + i + '.png', await png(colours[i]))).status(), 201);
          await check(button(page, 'Remove image ' + (i + 1))).toBeVisible();
        }
        const sixth = await upload('photo6.png', await png(colours[5]));
        assert.deepEqual([sixth.status(), (await sixth.json()).code], [409, 'IMAGE_LIMIT_REACHED']);
        await check(page.locator('.community-assets .error').first()).toBeVisible();
        await check(page.getByRole('list', { name: 'Story images' }).getByRole('listitem')).toHaveCount(5);

        await button(page, 'Remove image 2').click();
        await button(page, 'Keep image').click();
        assert.equal((await readStory(ctx, id)).images.length, 5);
        await button(page, 'Remove image 2').click();
        await button(page, 'Confirm removal').click();
        await check(page.getByText('Image removed.', { exact: true })).toBeVisible();
      });
      const images = (await readStory(ctx, id)).images;
      assert.equal(images.length, 4);
      const media = url(new URL(images[0].url, webOrigin).pathname + new URL(images[0].url, webOrigin).search);
      assert.equal((await ctx.request.get(media)).status(), 200);
      assert.notEqual((await guest.request.get(media)).status(), 200, 'draft media stays private');
      await request(ctx, 'PATCH', '/posts/' + id, { publicationStatus: 'Published' }, 200);
      assert.equal((await guest.request.get(media)).status(), 200);
      await pageFor(guest, '/posts/' + id, async page => {
        const gallery = page.getByRole('figure', { name: 'Story photos' });
        await check(gallery.getByRole('status')).toHaveText('Photo 1 of 4');
        await button(gallery, 'Next photo').click();
        await check(gallery.getByRole('status')).toHaveText('Photo 2 of 4');
        await gallery.locator('[tabindex="0"]').focus();
        await page.keyboard.press('End');
        await check(gallery.getByRole('status')).toHaveText('Photo 4 of 4');
        assert.ok(await gallery.locator('img').first().evaluate(image => image.complete && image.naturalWidth > 0));
      });
    });

    await run('BLG-12 / GEN-05 author page: join date, public content only and independent paging', async () => {
      const { ctx, user, name } = await traveller('profiled');
      for (let i = 1; i <= 11; i += 1) {
        const number = String(i).padStart(2, '0');
        await story(ctx, 'Profile story ' + number);
        const trip = await request(ctx, 'POST', '/itineraries', { title: 'Profile trip ' + number, countryCodes: ['EG'], startDate: '2030-05-01' }, 201);
        await request(ctx, 'PATCH', '/itineraries/' + trip.id, { visibility: 'Public' }, 200);
      }
      await story(ctx, 'Profile draft', [], 'Draft');
      await request(ctx, 'POST', '/itineraries', { title: 'Profile private trip', countryCodes: ['EG'], startDate: '2030-05-01' }, 201);
      const guest = await context();
      const profile = await request(guest, 'GET', '/authors/' + user.id, undefined, 200);
      assert.deepEqual([profile.posts.total, profile.itineraries.total], [11, 11]);
      await pageFor(guest, '/authors/' + user.id, async page => {
        await check(heading(page, name)).toBeVisible();
        const joined = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(profile.joinedAt));
        await check(page.getByText('Joined ' + joined, { exact: true })).toBeVisible();
        const stories = page.locator('.post-card h3');
        const trips = page.locator('.community-itineraries li');
        await check(stories).toHaveCount(10);
        await check(trips).toHaveCount(10);
        assert.equal(await stories.first().textContent(), 'Profile story 11');
        await button(page.getByRole('navigation', { name: 'Story pages' }), 'Next').click();
        await check(stories).toHaveText(['Profile story 01']);
        await check(trips).toHaveCount(10);
        await button(page.getByRole('navigation', { name: 'Itinerary pages' }), 'Next').click();
        await check(trips).toHaveCount(1);
        await check(stories).toHaveText(['Profile story 01']);
        await check(page.getByText('Profile draft', { exact: true })).toHaveCount(0);
        await check(page.getByText('Profile private trip', { exact: true })).toHaveCount(0);
      });
      await pageFor(guest, '/authors/' + 'f'.repeat(24), async page => {
        await check(heading(page, 'Author unavailable')).toBeVisible();
      });
    });

    await run('BLG-12 / ACC-12 a deactivated author has no public page and their story is concealed', async () => {
      const { ctx, user, name } = await traveller('departing');
      const title = 'Farewell story ' + suffix;
      const id = await story(ctx, title);
      const guest = await context();
      await pageFor(guest, '/authors/' + user.id, async page => {
        await check(heading(page, name)).toBeVisible();
        await check(page.locator('.post-card h3')).toHaveText([title]);
      });
      // ACC-12: the author deactivates their own account through the real API.
      await request(ctx, 'DELETE', '/users/me', { confirmed: true }, 204);
      await request(guest, 'GET', '/authors/' + user.id, undefined, 404);
      await pageFor(guest, '/authors/' + user.id, async page => {
        await check(heading(page, 'Author unavailable')).toBeVisible();
        await check(heading(page, name)).toHaveCount(0);
        await check(page.getByText(title, { exact: true })).toHaveCount(0);
      });
      await pageFor(guest, '/posts/' + id, async page => {
        await check(heading(page, 'Post not found')).toBeVisible();
        await check(page.getByText(title, { exact: true })).toHaveCount(0);
      });
    });

    await run('BLG-13 attach, follow and detach an own public itinerary', async () => {
      const { ctx } = await traveller('guide');
      const tripTitle = 'Attached trip ' + suffix;
      const trip = await request(ctx, 'POST', '/itineraries', { title: tripTitle, countryCodes: ['EG'], startDate: '2030-06-01' }, 201);
      await request(ctx, 'POST', '/itineraries', { title: 'Unshared trip', countryCodes: ['EG'], startDate: '2030-06-01' }, 201);
      await request(ctx, 'PATCH', '/itineraries/' + trip.id, { visibility: 'Public' }, 200);
      const id = await story(ctx, 'Guide story ' + suffix);
      const guest = await context();
      await pageFor(ctx, '/posts/' + id + '/edit', async page => {
        await button(page, 'Choose a public itinerary').click();
        const choice = page.getByLabel('Your public itineraries', { exact: true });
        await check(choice.locator('option')).toHaveText(['Select an itinerary', tripTitle]);
        await choice.selectOption({ label: tripTitle });
        await button(page, 'Attach itinerary').click();
        await check(page.getByText('Itinerary attached.', { exact: true })).toBeVisible();
      });
      await pageFor(guest, '/posts/' + id, async page => {
        await check(link(page, 'View itinerary: ' + tripTitle)).toHaveAttribute('href', '/itineraries/public/' + trip.id);
      });
      // Making the trip private removes it from the public story without touching the story itself.
      await request(ctx, 'PATCH', '/itineraries/' + trip.id, { visibility: 'Private' }, 200);
      assert.equal((await readStory(guest, id)).itinerary, null);
      await request(ctx, 'PATCH', '/itineraries/' + trip.id, { visibility: 'Public' }, 200);
      await pageFor(ctx, '/posts/' + id + '/edit', async page => {
        await button(page, 'Detach itinerary').click();
        await check(page.getByText('Itinerary removed.', { exact: true })).toBeVisible();
      });
      assert.equal((await readStory(guest, id)).itinerary, null);
      // Deleting an attached itinerary conceals it as well; the story stays public.
      await request(ctx, 'PATCH', '/posts/' + id + '/itinerary', { itineraryId: trip.id }, 200);
      assert.equal((await readStory(guest, id)).itinerary.title, tripTitle);
      await request(ctx, 'DELETE', '/itineraries/' + trip.id, { confirmed: true }, 204);
      await pageFor(guest, '/posts/' + id, async page => {
        await check(heading(page, 'Guide story ' + suffix)).toBeVisible();
        await check(page.getByText(tripTitle, { exact: false })).toHaveCount(0);
      });
    });

    await run('GEN-09 / GEN-10 a reported story is hidden from readers but stays visible to its author', async () => {
      const { ctx } = await traveller('moderated');
      const { ctx: reporter } = await traveller('reporter');
      const title = 'Moderated story ' + suffix;
      const id = await story(ctx, title);
      await pageFor(reporter, '/posts/' + id, async page => {
        await button(page, 'Report story').click();
        await page.getByLabel('Reason', { exact: true }).fill('Misleading advice');
        await button(page, 'Send report').click();
        await check(page.getByText('Reported. Thank you.', { exact: true })).toBeVisible();
      });
      await request(reporter, 'POST', '/reports', { targetKind: 'Post', targetId: id, reason: 'Again' }, 409);

      const admin = await administrator();
      await pageFor(admin, '/admin/moderation/Post/' + id, async page => {
        const report = page.locator('.evidence-report').filter({ hasText: 'Misleading advice' });
        await report.getByLabel('Resolution reason', { exact: true }).fill('Confirmed misleading');
        await button(report, 'Hide content').click();
        await button(report, 'Yes, hide content').click();
        await check(report.getByText('Resolved: Hidden', { exact: true })).toBeVisible();
      });
      await request(reporter, 'GET', '/posts/' + id, undefined, 404);
      assert.equal((await request(reporter, 'GET', '/posts?keyword=' + encodeURIComponent(title), undefined, 200)).total, 0);
      await pageFor(ctx, '/posts/' + id, async page => {
        await check(page.getByText('Hidden by moderation: only you and administrators can see this story.', { exact: true })).toBeVisible();
        await check(button(page, 'Like')).toHaveCount(0);
      });
      await pageFor(ctx, '/posts/' + id + '/edit', async page => {
        await check(page.getByText('Hidden by moderation: editing does not make it visible again.', { exact: true })).toBeVisible();
        await page.getByLabel('Title', { exact: true }).fill(title + ' edited');
        await button(page, 'Publish').click();
        await page.waitForURL(url('/posts/' + id), { timeout: 60000 });
      });
      await request(reporter, 'GET', '/posts/' + id, undefined, 404);
      const audit = await connection.collection('auditRecords').find({ targetKind: 'Post', action: 'ContentHidden' }).toArray();
      const own = audit.filter(entry => String(entry.targetId) === id);
      assert.deepEqual(own.map(entry => entry.context.reason), ['Confirmed misleading']);
    });

    await run('GEN-09 / GEN-10 every target kind: one report per reader, then dismiss, hide and delete with visibility and audit', async () => {
      const { ctx: author, user } = await traveller('matrix');
      const { ctx: reader } = await traveller('matrix-reader');
      const admin = await administrator();
      const guest = await context();
      const hotel = await request(admin, 'POST', '/hotels', {
        name: 'Community fixture hotel ' + suffix, address: '84 Acceptance Street', description: 'Review moderation fixture',
        cityId: 'cairo', countryCode: 'EG', starClass: 4, amenities: ['WiFi']
      }, 201);
      const parent = await story(author, 'Comment parent ' + suffix);
      const reviewIds = async () => (await request(guest, 'GET', '/hotels/' + hotel.id + '/reviews?page=1', undefined, 200)).items.map(item => item.id);
      const status = async (ctx, path) => (await send(ctx, 'GET', path)).status();
      const kinds = {
        Post: {
          create: label => story(author, label),
          isPublic: async id => await status(guest, '/posts/' + id) === 200,
          authorRead: id => status(author, '/posts/' + id)
        },
        Comment: {
          create: async label => (await request(author, 'POST', '/posts/' + parent + '/comments', { body: label }, 201)).id,
          isPublic: async id => (await readStory(guest, parent)).comments.items.some(item => item.id === id),
          authorRead: id => status(author, '/comments/' + id + '/mine')
        },
        Itinerary: {
          create: async label => {
            const trip = await request(author, 'POST', '/itineraries', { title: label, countryCodes: ['EG'], startDate: '2030-07-01' }, 201);
            await request(author, 'PATCH', '/itineraries/' + trip.id, { visibility: 'Public' }, 200);
            return trip.id;
          },
          isPublic: async id => await status(guest, '/itineraries/public/' + id) === 200,
          authorRead: id => status(author, '/itineraries/' + id)
        },
        // SIMULATED: a stored review stands in for a completed paid stay; reports and moderation are real.
        Review: {
          create: async label => {
            const _id = new Types.ObjectId();
            const now = new Date();
            await connection.collection('reviews').insertOne({
              _id, hotelBookingId: new Types.ObjectId(), hotelId: new Types.ObjectId(hotel.id), authorId: new Types.ObjectId(user.id),
              rating: 4, body: label, moderationState: 'Visible', deletedAt: null, reply: null, createdAt: now, updatedAt: now
            });
            return _id.toHexString();
          },
          isPublic: async id => (await reviewIds()).includes(id),
          authorRead: null
        }
      };
      for (const [kind, target] of Object.entries(kinds)) {
        const label = action => kind + ' ' + action + ' ' + suffix;
        const report = async id => (await request(reader, 'POST', '/reports', { targetKind: kind, targetId: id, reason: 'Matrix report' }, 201)).id;
        const actions = {
          Dismissed: async id => request(admin, 'PATCH', '/admin/reports/' + await report(id), { resolution: 'Dismissed', reason: 'Matrix decision' }, 200),
          Hidden: async id => request(admin, 'PATCH', '/admin/reports/' + await report(id), { resolution: 'Hidden', reason: 'Matrix decision' }, 200),
          Deleted: async id => request(admin, 'PATCH', '/admin/reports/' + await report(id), { resolution: 'Deleted', reason: 'Matrix decision' }, 200),
          DirectHide: async id => request(admin, 'PATCH', '/admin/content/' + kind + '/' + id + '/hide', { confirmed: true, reason: 'Matrix decision' }, 200),
          DirectDelete: async id => request(admin, 'DELETE', '/admin/content/' + kind + '/' + id, { confirmed: true, reason: 'Matrix decision' }, 204)
        };
        const auditActions = { Dismissed: 'ReportDismissed', Hidden: 'ContentHidden', Deleted: 'ContentDeleted', DirectHide: 'ContentHidden', DirectDelete: 'ContentDeleted' };
        for (const [action, moderate] of Object.entries(actions)) {
          const id = await target.create(label(action));
          const step = kind + ' ' + action;
          assert.equal(await target.isPublic(id), true, step + ': public before moderation');
          const resolved = await moderate(id);
          if (!action.startsWith('Direct')) {
            assert.equal(resolved.resolution, action, step);
            await request(reader, 'POST', '/reports', { targetKind: kind, targetId: id, reason: 'Second report' }, action === 'Dismissed' ? 409 : 404);
          }
          assert.equal(await target.isPublic(id), action === 'Dismissed', step + ': public visibility after moderation');
          const deleted = auditActions[action] === 'ContentDeleted';
          assert.equal(await status(admin, '/admin/content/' + kind + '/' + id), deleted ? 404 : 200, step + ': administrator evidence');
          if (target.authorRead !== null) assert.equal(await target.authorRead(id), deleted ? 404 : 200, step + ': author access');
          const auditTarget = action === 'Dismissed' ? resolved.id : id;
          const audit = await connection.collection('auditRecords').find({ targetId: new Types.ObjectId(auditTarget) }).toArray();
          assert.deepEqual(audit.map(entry => [entry.action, entry.context.reason]), [[auditActions[action], 'Matrix decision']], step + ': one audit record');
        }
        // Ordinary travellers never reach moderation, whatever the page shows.
        const protectedId = await target.create(label('Protected'));
        await request(reader, 'PATCH', '/admin/content/' + kind + '/' + protectedId + '/hide', { confirmed: true, reason: 'Not allowed' }, 403);
        assert.equal(await target.isPublic(protectedId), true);
      }
    });

    await run('GEN-09 review and itinerary report forms: empty reason, success and duplicate', async () => {
      const { ctx: author, user } = await traveller('form-author');
      const { ctx: reader } = await traveller('form-reader');
      const admin = await administrator();
      const hotel = await request(admin, 'POST', '/hotels', {
        name: 'Report form hotel ' + suffix, address: '85 Acceptance Street', description: 'Report form fixture',
        cityId: 'cairo', countryCode: 'EG', starClass: 3, amenities: ['WiFi']
      }, 201);
      const now = new Date();
      await connection.collection('reviews').insertOne({
        _id: new Types.ObjectId(), hotelBookingId: new Types.ObjectId(), hotelId: new Types.ObjectId(hotel.id), authorId: new Types.ObjectId(user.id),
        rating: 2, body: 'Report form review', moderationState: 'Visible', deletedAt: null, reply: null, createdAt: now, updatedAt: now
      });
      const trip = await request(author, 'POST', '/itineraries', { title: 'Report form trip', countryCodes: ['EG'], startDate: '2030-08-01' }, 201);
      await request(author, 'PATCH', '/itineraries/' + trip.id, { visibility: 'Public' }, 200);
      for (const [path, label] of [['/hotels/' + hotel.id, 'Report review'], ['/itineraries/public/' + trip.id, 'Report itinerary']]) {
        const submit = async (page, outcome) => {
          await button(page, label).click();
          const reportForm = page.getByRole('form', { name: label, exact: true });
          if (outcome === 'Reported. Thank you.') {
            await button(reportForm, 'Send report').click();
            await check(reportForm.getByRole('alert')).toHaveText(/reason/i);
          }
          await reportForm.getByLabel('Reason', { exact: true }).fill('Synthetic acceptance report');
          await button(reportForm, 'Send report').click();
          await check(page.getByText(outcome, { exact: true })).toBeVisible();
        };
        await pageFor(reader, path, page => submit(page, 'Reported. Thank you.'));
        await pageFor(reader, path, page => submit(page, 'You already reported this.'));
      }
    });

    await run('ACC-10 / ACC-11 / GEN-04 role access, sign-in return to writing, and recoverable loading errors', async () => {
      await traveller('gated');
      const admin = await administrator();
      await pageFor(admin, '/posts/new', async page => {
        await check(heading(page, 'Stories are for travellers')).toBeVisible();
        await check(button(page, 'Publish')).toHaveCount(0);
      });
      await request(admin, 'POST', '/posts', { title: 'Admin story', body: 'Body', tags: [], publicationStatus: 'Published' }, 403);
      const guest = await context();
      await request(guest, 'POST', '/posts', { title: 'Guest story', body: 'Body', tags: [], publicationStatus: 'Published' }, 401);
      await pageFor(guest, '/posts/new', async page => {
        await link(page, 'Sign in or register').click();
        await page.locator('#login-email').fill(email('gated'));
        await page.locator('#login-password').fill(password);
        await button(page, 'Sign in').click();
        await page.waitForURL(url('/posts/new'), { timeout: 60000 });
        await check(heading(page, 'Write a story')).toBeVisible();
      });
      await pageFor(guest, '/posts/mine', async page => {
        await check(page.getByText('You have not written any stories yet.', { exact: true })).toBeVisible();
      });
      // SIMULATED outage: only the browser's feed request is interrupted; Retry then uses the real API.
      const offline = await context();
      let release;
      const held = new Promise(done => { release = done; });
      await offline.route('**/api/posts?*', async route => { await held; await route.abort(); });
      await pageFor(offline, '/posts', async page => {
        await check(page.getByText('Loading stories…', { exact: true })).toBeVisible();
        release();
        await check(button(page, 'Retry')).toBeVisible();
        await check(page.locator('.post-results [role="alert"]').first()).toBeVisible();
        await offline.unroute('**/api/posts?*');
        await button(page, 'Retry').click();
        await check(page.locator('.post-results .result-count')).toBeVisible();
        await check(button(page, 'Retry')).toHaveCount(0);
      });
    });

    await run('GEN-05 / GEN-14 phone and tablet layouts without horizontal page scroll', async () => {
      const { ctx, user } = await traveller('responsive');
      const tag = 'fit' + suffix;
      const id = await story(ctx, 'Responsive story with a deliberately long title ' + 'w'.repeat(60), [tag, 'm'.repeat(30)]);
      for (const viewport of [{ width: 375, height: 812 }, { width: 768, height: 1024 }]) {
        for (const path of ['/posts', '/posts/new', '/posts/mine', '/posts/' + id, '/posts/' + id + '/edit', '/authors/' + user.id, '/tags/' + tag]) {
          await pageFor(ctx, path, async page => {
            await page.locator('h1').first().waitFor();
            await page.waitForLoadState('networkidle');
            const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
            assert.ok(overflow <= 1, `${path} at ${viewport.width}px scrolls sideways by ${overflow}px`);
          }, viewport);
        }
      }
    });
  } finally {
    await Promise.allSettled(contexts.map(ctx => ctx.close()));
  }
  if (failures.length) throw new AggregateError(failures, 'Community acceptance failed: ' + failures.map(f => f.message).join('; '));
  console.log('Community acceptance passed (issue #84)');
}
