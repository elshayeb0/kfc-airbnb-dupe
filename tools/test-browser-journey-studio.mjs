import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect } from '@playwright/test';
import sharp from 'sharp';
import { readConfig } from '../apps/api/dist/platform/config.js';

/**
 * Issue #83 (M2 QA): Journey Studio acceptance in a real browser against the real API.
 * ITN-01/03/05/07/08/09/10/12/14/16/18/20/21/25/26/28, BON-02 and GEN-05 responsive/keyboard checks.
 * Every fixture lives in the disposable test database created by tools/test-browser.mjs.
 * FX amounts use the harness's synthetic seven-currency snapshot, never a live provider.
 */
export async function verifyJourneyStudio({ browser, connection, database, webOrigin, env }) {
  assert.match(database.databaseName, /^giu_airbnb_test_[a-f0-9]{32}$/);
  assert.equal(connection.name, database.databaseName);
  const config = readConfig(env);
  assert.equal(config.environment, 'test');
  assert.equal(config.database.name, database.databaseName);

  const check = expect.configure({ timeout: 20000 });
  const contexts = [];
  const failures = [];
  const password = 'JourneyFixture12345';
  const suffix = randomUUID().slice(0, 8);
  const day = offset => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
  const plus = (date, offset) => new Date(Date.parse(date + 'T00:00:00Z') + offset * 86400000).toISOString().slice(0, 10);
  const email = role => 'journey-' + role + '-' + suffix + '@example.com';
  const button = (scope, name) => scope.getByRole('button', { name, exact: true });
  const form = (scope, name) => scope.getByRole('form', { name, exact: true });
  const summary = (scope, text) => scope.locator('summary').filter({ hasText: text });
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
  /** A fresh signed-in traveller per scenario keeps lists, budgets and favourites independent. */
  async function traveller(role) {
    const ctx = await context();
    const user = await request(ctx, 'POST', '/auth/register', {
      name: 'Journey ' + role, email: email(role), password, consent: true
    }, 201);
    await request(ctx, 'POST', '/auth/login', { email: email(role), password }, 200);
    return { ctx, user };
  }
  async function trip(ctx, title, countryCodes, startDate, cities) {
    const created = await request(ctx, 'POST', '/itineraries', { title, countryCodes, startDate }, 201);
    for (const cityId of cities) await request(ctx, 'POST', '/itineraries/' + created.id + '/days', { cityId, notes: '' }, 201);
    return request(ctx, 'GET', '/itineraries/' + created.id, undefined, 200);
  }
  async function run(name, action) {
    try {
      await action();
      console.log('PASS: journey studio ' + name);
    } catch (error) {
      console.error('FAIL: journey studio ' + name, error);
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
  /** Product Remove: the dialog's required checkbox is the destructive confirmation. */
  async function confirmRemoval(page, trigger, label) {
    await trigger.click();
    const dialog = page.getByRole('dialog');
    await check(dialog).toBeVisible();
    const submit = button(dialog, label);
    await submit.click();
    // Without the confirmation the native required checkbox blocks the request.
    await check(dialog).toBeVisible();
    assert.equal(await dialog.getByRole('checkbox').evaluate(box => box.validity.valueMissing), true);
    await dialog.getByRole('checkbox').check();
    const [deleted] = await Promise.all([
      page.waitForResponse(r => r.request().method() === 'DELETE' && r.url().startsWith(apiUrl('/')), { timeout: 30000 }),
      submit.click()
    ]);
    assert.ok([200, 204].includes(deleted.status()), label + ': ' + deleted.status() + ' ' + await deleted.text());
  }
  async function studioSection(page, name) {
    await button(page.getByRole('navigation', { name: 'Studio workspace' }), name).click();
  }
  /** Open a disclosure only when it is closed; refreshed lists keep earlier details open. */
  async function expand(summaryLocator) {
    await summaryLocator.first().waitFor();
    if (!(await summaryLocator.first().evaluate(node => node.parentElement.open))) await summaryLocator.first().click();
  }
  const filmstrip = page => page.getByRole('region', { name: 'Itinerary days', exact: true });
  /** Desktop selects days through the filmstrip frames ("Day 03 1 Feb Cairo"). */
  async function goToDay(page, position) {
    await filmstrip(page).getByRole('button', { name: new RegExp('^Day ' + String(position).padStart(2, '0') + ' ') }).click();
  }
  /** Collect same-origin API requests of one method, to prove a blocked action sent nothing. */
  /**
   * GEN-05 / ITN-08: names of the keydown listeners currently registered on the document, read through the
   * DevTools protocol. dnd-kit's KeyboardSensor registers its handleKeyDown there one task after pickup and
   * removes it when the drag ends, so this is direct evidence that the sensor can receive keys (issue #83).
   */
  async function documentKeydownListeners(cdp) {
    const group = 'keyboard-sensor';
    const { result } = await cdp.send('Runtime.evaluate', { expression: 'document', objectGroup: group });
    const { listeners } = await cdp.send('DOMDebugger.getEventListeners', { objectId: result.objectId, objectGroup: group });
    const names = [];
    for (const listener of listeners.filter(item => item.type === 'keydown' && item.handler)) {
      const { result: name } = await cdp.send('Runtime.callFunctionOn', { objectId: listener.handler.objectId, functionDeclaration: 'function () { return this.name; }', returnByValue: true });
      names.push(name.value);
    }
    await cdp.send('Runtime.releaseObjectGroup', { objectGroup: group });
    return names;
  }

  function recordRequests(page, method) {
    const seen = [];
    page.on('request', sent => { if (sent.method() === method && sent.url().startsWith(apiUrl('/'))) seen.push(sent.url()); });
    return seen;
  }
  /**
   * A real mouse drag (press, stepped moves, release) on a day's grip, moving the dragged frame's centre
   * onto the target frame's centre as a user lining up the two cards would; returns the saved order.
   */
  async function pointerDrag(page, grip, target) {
    await check(grip).toBeVisible();
    await check(target).toBeVisible();
    const from = await grip.boundingBox();
    const dragged = await grip.locator('xpath=ancestor::li[1]').boundingBox();
    const over = await target.locator('xpath=ancestor::li[1]').boundingBox();
    const [x, y] = [from.x + from.width / 2, from.y + from.height / 2];
    const shift = over.x + over.width / 2 - (dragged.x + dragged.width / 2);
    const [reordered] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/days/reorder') && r.request().method() === 'PATCH', { timeout: 30000 }),
      (async () => {
        await page.mouse.move(x, y);
        await page.mouse.down();
        for (let step = 1; step <= 20; step += 1) await page.mouse.move(x + shift * step / 20, y);
        await page.mouse.up();
      })()
    ]);
    assert.equal(reordered.status(), 200, await reordered.text());
    return reordered.request().postDataJSON().dayIds;
  }
  /** Inline legacy Remove: submitting without the tick keeps the form open and sends no DELETE. */
  async function unconfirmedSubmitIsBlocked(page, removal, label, deletes) {
    const before = deletes.length;
    await button(removal, label).click();
    assert.equal(await removal.getByRole('checkbox').evaluate(box => box.validity.valueMissing), true);
    await page.waitForTimeout(500);
    assert.equal(deletes.length, before, label + ' sent a request without confirmation');
    await check(removal).toBeVisible();
  }
  async function confirmedInlineRemoval(page, submit) {
    const [deleted] = await Promise.all([
      page.waitForResponse(r => r.request().method() === 'DELETE' && r.url().startsWith(apiUrl('/')), { timeout: 30000 }),
      submit.click()
    ]);
    assert.ok([200, 204].includes(deleted.status()), deleted.status() + ' ' + await deleted.text());
  }

  try {
    await run('ITN-01 / ITN-03 create, newest-first 10/11 paging, edit and confirmed delete', async () => {
      const { ctx } = await traveller('library');
      for (let i = 1; i <= 11; i++) {
        await request(ctx, 'POST', '/itineraries', { title: 'Order trip ' + String(i).padStart(2, '0'), countryCodes: ['EG'], startDate: day(40) }, 201);
      }
      await pageFor(ctx, '/itineraries/mine', async page => {
        const results = page.getByRole('group', { name: 'Itineraries results' });
        const titles = () => results.getByRole('heading', { level: 2 }).allTextContents();
        await check(results.getByRole('heading', { name: 'Order trip 11', exact: true })).toBeVisible();
        assert.deepEqual(await titles(), Array.from({ length: 10 }, (_, i) => 'Order trip ' + String(11 - i).padStart(2, '0')));
        const pages = page.getByRole('navigation', { name: 'Itineraries pages' });
        await check(pages.getByRole('status')).toHaveText('Page 1 of 2');
        await button(pages, 'Next').click();
        await check(pages.getByRole('status')).toHaveText('Page 2 of 2');
        await check(results.getByRole('heading', { name: 'Order trip 01', exact: true })).toBeVisible();
        assert.deepEqual(await titles(), ['Order trip 01']);
        await check(button(pages, 'Next')).toBeDisabled();

        // Invalid input: no destination is blocked in the browser and the typed values stay.
        await expand(summary(page, 'New itinerary'));
        const create = form(page, 'Create itinerary');
        await create.locator('input[name="title"]').fill('Studio café – رحلة');
        await create.locator('input[name="startDate"]').fill(day(45));
        await button(create, 'Create itinerary').click();
        const search = create.getByRole('searchbox');
        assert.equal(await search.evaluate(input => input.validationMessage), 'Choose at least one destination country.');
        assert.equal(await create.locator('input[name="title"]').inputValue(), 'Studio café – رحلة');
        assert.equal(await create.locator('input[name="startDate"]').inputValue(), day(45));
        await create.locator('input[name="countryCodes"][value="EG"]').check();
        await create.locator('input[name="countryCodes"][value="GB"]').check();
        await button(create, 'Create itinerary').click();
        await page.waitForURL(/\/itineraries\/[a-f0-9]{24}$/, { timeout: 60000 });
        const id = page.url().split('/').at(-1);
        await check(page.getByRole('heading', { level: 1, name: 'Studio café – رحلة' })).toBeVisible();
        const created = await request(ctx, 'GET', '/itineraries/' + id, undefined, 200);
        assert.deepEqual([created.visibility, created.startDate, [...created.countryCodes].sort()], ['Private', day(45), ['EG', 'GB']]);

        await studioSection(page, 'Trip settings');
        const settings = form(page, 'Save itinerary');
        await settings.locator('input[name="title"]').fill('Studio café edited');
        await button(settings, 'Save itinerary').click();
        await check(page.getByText('Studio café edited', { exact: true }).first()).toBeVisible();
        assert.equal((await request(ctx, 'GET', '/itineraries/' + id, undefined, 200)).title, 'Studio café edited');

        await confirmRemoval(page, button(page, 'Delete itinerary'), 'Delete itinerary');
        await page.waitForURL(url('/itineraries/mine'), { timeout: 60000 });
        await request(ctx, 'GET', '/itineraries/' + id, undefined, 404);
      });
    });

    await run('ITN-05 / ITN-07 / ITN-08 / ITN-09 days: add, edit, reorder, delete, dates and city groups', async () => {
      const { ctx } = await traveller('days');
      const start = day(50);
      const created = await request(ctx, 'POST', '/itineraries', { title: 'Days journey', countryCodes: ['EG', 'GB'], startDate: start }, 201);
      const path = '/itineraries/' + created.id;
      await pageFor(ctx, path, async page => {
        const first = form(page, 'Add day');
        await first.locator('select[name="cityId"] option[value="cairo"]').waitFor({ state: 'attached' });
        await first.locator('select[name="cityId"]').selectOption('cairo');
        await first.locator('textarea[name="notes"]').fill('Arrive in Cairo');
        await button(first, 'Add day').click();
        const film = page.getByRole('region', { name: 'Itinerary days', exact: true });
        await check(film).toBeVisible();
        await expand(summary(film, 'Add day'));
        const second = form(film, 'Add day');
        await second.locator('select[name="cityId"] option[value="london"]').waitFor({ state: 'attached' });
        await second.locator('select[name="cityId"]').selectOption('london');
        await button(second, 'Add day').click();
        await check(button(film, 'Reorder day 2, London')).toBeAttached();
        await request(ctx, 'POST', path + '/days', { cityId: 'cairo', notes: 'Back to Cairo' }, 201);
        await page.reload();
        let read = await request(ctx, 'GET', path, undefined, 200);
        assert.deepEqual(read.days.map(d => [d.position, d.cityId, d.date]), [[1, 'cairo', start], [2, 'london', plus(start, 1)], [3, 'cairo', plus(start, 2)]]);
        let budget = await request(ctx, 'GET', path + '/budget-summary', undefined, 200);
        assert.deepEqual(budget.cityGroups.map(g => [g.cityId, g.dayCount]), [['cairo', 1], ['london', 1], ['cairo', 1]]);

        // ITN-08: move day 3 to position 2 through the day editor; dates follow positions.
        await goToDay(page, 3);
        const third = page.getByRole('region', { name: 'Day 3, Cairo' });
        await expand(summary(third, 'Edit day 3'));
        const move = form(third, 'Move day');
        await move.locator('select[name="position"]').selectOption('2');
        await button(move, 'Move day').click();
        await check(page.getByRole('region', { name: 'Day 2, Cairo' })).toBeVisible();
        read = await request(ctx, 'GET', path, undefined, 200);
        assert.deepEqual(read.days.map(d => [d.cityId, d.notes ?? '', d.date]), [['cairo', 'Arrive in Cairo', start], ['cairo', 'Back to Cairo', plus(start, 1)], ['london', '', plus(start, 2)]]);
        budget = await request(ctx, 'GET', path + '/budget-summary', undefined, 200);
        assert.deepEqual(budget.cityGroups.map(g => [g.cityId, g.dayCount, g.checkInDate, g.checkOutDate]),
          [['cairo', 2, start, plus(start, 2)], ['london', 1, plus(start, 2), plus(start, 3)]]);
        await studioSection(page, 'Journey day planner');
        await check(page.getByRole('complementary', { name: 'Trip budget' }).getByText(new RegExp('Cairo · 2 days' + start)).first()).toBeAttached();

        // ITN-05: edit the London day's notes; ITN-07: delete the first day with confirmation.
        await goToDay(page, 3);
        const london = page.getByRole('region', { name: 'Day 3, London' });
        await expand(summary(london, 'Edit day 3'));
        const edit = form(london, 'Save day');
        await edit.locator('textarea[name="notes"]').fill('Theatre night');
        await button(edit, 'Save day').click();
        await check(london.getByRole('paragraph').filter({ hasText: /^Theatre night$/ })).toBeVisible();
        await goToDay(page, 1);
        const firstDay = page.getByRole('region', { name: 'Day 1, Cairo' });
        await expand(summary(firstDay, 'Edit day 1'));
        await confirmRemoval(page, button(firstDay, 'Delete day'), 'Delete day');
        await check(page.getByRole('region', { name: 'Day 1, Cairo' })).toBeVisible();
        read = await request(ctx, 'GET', path, undefined, 200);
        assert.deepEqual(read.days.map(d => [d.position, d.cityId, d.notes ?? '', d.date]), [[1, 'cairo', 'Back to Cairo', start], [2, 'london', 'Theatre night', plus(start, 1)]]);
      });

      // ITN-05 limit: 60 days hide the add control and the API refuses a 61st day.
      const long = await trip(ctx, 'Sixty day limit', ['EG'], day(60), Array.from({ length: 60 }, () => 'cairo'));
      assert.equal(long.days.length, 60);
      const refused = await ctx.request.post(apiUrl('/itineraries/' + long.id + '/days'), {
        headers: { Origin: webOrigin, 'Idempotency-Key': randomUUID() }, data: { cityId: 'cairo', notes: '' }
      });
      assert.equal(refused.status(), 409);
      assert.equal((await refused.json()).code, 'STATE_CONFLICT');
      await pageFor(ctx, '/itineraries/' + long.id, async page => {
        const film = page.getByRole('region', { name: 'Itinerary days', exact: true });
        await check(film.getByRole('combobox', { name: 'Jump to a day' }).locator('option')).toHaveCount(60);
        await check(summary(film, 'Add day')).toHaveCount(0);
      });
    });

    await run('ITN-10 / ITN-12 activity edit, keyboard close, images (type, limit, removal) and confirmed delete', async () => {
      const { ctx } = await traveller('activities');
      const plan = await trip(ctx, 'Activity journey', ['EG'], day(55), ['cairo']);
      const path = '/itineraries/' + plan.id;
      const activity = await request(ctx, 'POST', path + '/days/' + plan.days[0].id + '/activities',
        { name: 'Museum visit', description: 'Morning tour', time: '09:30', attractionId: null, cost: { amount: '15.00', currency: 'USD' } }, 201);
      const activityList = '/itineraries/' + plan.id + '/days/' + plan.days[0].id + '/activities?page=1';
      const readActivity = async () => (await request(ctx, 'GET', activityList, undefined, 200)).items.find(item => item.id === activity.id);
      const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#2a6f97' } }).png().toBuffer();
      await pageFor(ctx, path, async page => {
        const editButton = button(page, 'Edit activity: Museum visit');
        await editButton.click();
        const inspector = page.locator('#studio-activity-inspector');
        await check(inspector.getByRole('heading', { name: 'Edit activity' })).toBeFocused();
        // Keyboard: Escape on a clean editor closes it and returns focus to the trigger.
        await page.keyboard.press('Escape');
        await check(inspector).toHaveCount(0);
        await check(editButton).toBeFocused();
        await editButton.click();
        const save = form(inspector, 'Save activity');
        await save.locator('input[name="name"]').fill('Egyptian Museum visit');
        await button(save, 'Save activity').click();
        await check(page.getByText('Activity saved.', { exact: true })).toBeVisible();
        await check(page.getByRole('heading', { name: 'Egyptian Museum visit', exact: true })).toBeVisible();

        await expand(page.locator('summary[aria-label="Manage activity: Egyptian Museum visit"]'));
        await expand(summary(page, 'Images (0)'));
        const upload = form(page, 'Upload activity image');
        await upload.locator('input[name="file"]').setInputFiles({ name: 'notes.png', mimeType: 'image/png', buffer: Buffer.from('not an image') });
        await button(upload, 'Upload activity image').click();
        await check(upload.getByText(/JPEG|PNG|image/i).last()).toBeVisible();
        const rejected = await readActivity();
        assert.equal(rejected.images.length, 0, 'An unsupported file must not be attached');
        await upload.locator('input[name="file"]').setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: png });
        const [uploaded] = await Promise.all([
          page.waitForResponse(r => r.url() === apiUrl('/activities/' + activity.id + '/images') && r.request().method() === 'POST'),
          button(upload, 'Upload activity image').click()
        ]);
        assert.equal(uploaded.status(), 201, await uploaded.text());
      });
      for (let i = 0; i < 4; i++) {
        const response = await ctx.request.post(apiUrl('/activities/' + activity.id + '/images'), {
          headers: { Origin: webOrigin }, multipart: { file: { name: 'photo-' + i + '.png', mimeType: 'image/png', buffer: png } }
        });
        assert.equal(response.status(), 201, await response.text());
      }
      const sixth = await ctx.request.post(apiUrl('/activities/' + activity.id + '/images'), {
        headers: { Origin: webOrigin }, multipart: { file: { name: 'photo-6.png', mimeType: 'image/png', buffer: png } }
      });
      assert.equal(sixth.status(), 409);
      assert.equal((await sixth.json()).code, 'IMAGE_LIMIT_REACHED');
      await pageFor(ctx, path, async page => {
        await expand(page.locator('summary[aria-label="Manage activity: Egyptian Museum visit"]'));
        await expand(summary(page, 'Images (5)'));
        await check(form(page, 'Upload activity image')).toHaveCount(0);
        await expand(summary(page, 'Remove image 1'));
        const remove = form(page, 'Remove image 1');
        await remove.getByRole('checkbox').check();
        await button(remove, 'Remove image 1').click();
        await check(summary(page, 'Images (4)')).toBeVisible();
        assert.equal((await readActivity()).images.length, 4);
        await expand(summary(page, 'Images (4)'));
        await check(form(page, 'Upload activity image')).toBeVisible();

        await confirmRemoval(page, button(page, 'Delete activity'), 'Delete activity');
        await check(page.getByText('No activities scheduled for this day.', { exact: true })).toBeVisible();
        assert.equal(await readActivity(), undefined);
      });
    });

    await run('ITN-14 / ITN-16 / ITN-18 budget and transport CRUD, totals and preferred currency (synthetic FX)', async () => {
      const { ctx } = await traveller('budget');
      const plan = await trip(ctx, 'Budget journey', ['EG', 'GB'], day(65), ['cairo', 'london']);
      const path = '/itineraries/' + plan.id;
      const [cairoDay, londonDay] = plan.days;
      await request(ctx, 'POST', path + '/days/' + cairoDay.id + '/activities',
        { name: 'Pyramids', description: 'Guided', time: null, attractionId: null, cost: { amount: '10.00', currency: 'USD' } }, 201);
      await pageFor(ctx, path, async page => {
        const cairo = page.getByRole('region', { name: 'Day 1, Cairo' });
        await expand(summary(cairo, 'New budget entry'));
        const add = form(cairo, 'Add budget entry');
        await add.locator('input[name="amount"]').fill('20');
        await add.locator('select[name="currency"] option[value="USD"]').waitFor({ state: 'attached' });
        await add.locator('select[name="currency"]').selectOption('USD');
        await button(add, 'Add budget entry').click();
        await check(cairo.getByText('USD 20', { exact: true })).toBeVisible();
        await expand(summary(cairo, 'Edit budget entry'));
        const edit = form(cairo, 'Save budget entry');
        await edit.locator('input[name="amount"]').fill('25');
        await button(edit, 'Save budget entry').click();
        await check(cairo.getByText('USD 25', { exact: true })).toBeVisible();

        await studioSection(page, 'Travel & bookings');
        await expand(summary(page, 'New transport cost'));
        const transport = form(page, 'Add transport cost');
        await transport.locator('select[name="dayId"]').selectOption(londonDay.id);
        await transport.locator('input[name="mode"]').fill('Train');
        await transport.locator('select[name="fromCityId"]').selectOption('cairo');
        await transport.locator('select[name="toCityId"]').selectOption('london');
        await transport.locator('input[name="amount"]').fill('30');
        await transport.locator('select[name="currency"]').selectOption('USD');
        await button(transport, 'Add transport cost').click();
        const transportList = page.getByRole('group', { name: 'Transport costs results' });
        await check(transportList.getByText('Day 2 · USD 30', { exact: true })).toBeVisible();
        await expand(summary(transportList, 'Edit transport'));
        const transportEdit = form(transportList, 'Save transport cost');
        await transportEdit.locator('input[name="amount"]').fill('35');
        await button(transportEdit, 'Save transport cost').click();
        await check(transportList.getByText('Day 2 · USD 35', { exact: true })).toBeVisible();

        const egp = await request(ctx, 'GET', path + '/budget-summary', undefined, 200);
        assertBudget(egp, 'EGP');
        await studioSection(page, 'Journey day planner');
        await check(page.getByRole('complementary', { name: 'Trip budget' }).getByText(egp.total, { exact: true })).toBeVisible();

        // ITN-18: the preferred currency converts every total with the dated synthetic snapshot.
        const profile = await request(ctx, 'GET', '/users/me', undefined, 200);
        await request(ctx, 'PATCH', '/users/me', { name: profile.name, phone: profile.phone, preferredCurrency: 'EUR' }, 200);
        await page.reload();
        const eur = await request(ctx, 'GET', path + '/budget-summary', undefined, 200);
        assertBudget(eur, 'EUR');
        assert.equal(eur.rateDate.slice(0, 10), new Date().toISOString().slice(0, 10));
        const panel = page.getByRole('complementary', { name: 'Trip budget' });
        await check(panel.getByText(eur.total, { exact: true })).toBeVisible();
        await check(panel.getByText('EUR', { exact: true }).first()).toBeVisible();
        await check(panel.getByText(new RegExp('Exchange rates · ' + eur.rateDate.slice(0, 10))).first()).toBeAttached();

        // Deleting the transport and budget entry removes them from the totals (legacy and product confirmations).
        await studioSection(page, 'Travel & bookings');
        await confirmRemoval(page, button(page.getByRole('group', { name: 'Transport costs results' }), 'Delete transport cost'), 'Delete transport cost');
        await check(page.getByText('No intercity transport costs.', { exact: true })).toBeVisible();
        await studioSection(page, 'Journey day planner');
        const cairoAgain = page.getByRole('region', { name: 'Day 1, Cairo' });
        await expand(summary(cairoAgain, 'Delete budget entry'));
        const removeEntry = form(cairoAgain, 'Delete budget entry');
        await removeEntry.getByRole('checkbox').check();
        await button(removeEntry, 'Delete budget entry').click();
        await check(cairoAgain.getByText('No separate budget entries for this day.', { exact: true })).toBeVisible();
        const after = await request(ctx, 'GET', path + '/budget-summary', undefined, 200);
        assert.equal(after.total, '5.00', 'Only the EUR-converted USD 10 activity cost remains');
      });

      /**
       * ITN-14/16 expected totals for: activity cost USD 10 (day 1, Cairo), Food entry USD 25 (day 1),
       * intercity Train USD 35 (day 2, London). Synthetic rates: 1 USD = 50 EGP = 0.5 EUR.
       */
      function assertBudget(summaryResult, currency) {
        assert.equal(summaryResult.currency, currency);
        const rate = currency === 'EGP' ? 50 : 0.5;
        const money = usdAmount => (usdAmount * rate).toFixed(2);
        // The USD 10 activity cost appears once, under Activities; day and city totals include it once too.
        assert.deepEqual(summaryResult.categories, [
          { category: 'Food', amount: money(25) }, { category: 'Accommodation', amount: money(0) },
          { category: 'LocalTransport', amount: money(0) }, { category: 'Activities', amount: money(10) },
          { category: 'IntercityTransport', amount: money(35) },
        ]);
        assert.equal(summaryResult.total, money(70));
        assert.deepEqual(summaryResult.days.map(d => d.total), [money(35), money(35)]);
        assert.deepEqual(summaryResult.cityGroups.map(g => [g.cityId, g.total]), [['cairo', money(35)], ['london', money(35)]]);
      }
    });

    await run('ITN-20 / ITN-21 public transition, search filters, removal, clone attribution and independence', async () => {
      const { ctx: owner, user: author } = await traveller('publisher');
      const title = 'Lantern route ' + suffix;
      const plan = await trip(owner, title, ['EG'], day(70), ['cairo', 'cairo']);
      const path = '/itineraries/' + plan.id;
      await request(owner, 'POST', path + '/days/' + plan.days[0].id + '/activities',
        { name: 'Khan el-Khalili', description: 'Evening market', time: '19:00', attractionId: null, cost: null }, 201);
      const guest = await context();
      const searchFor = async (page, keyword, filters = {}) => {
        await page.locator('#public-itinerary-search').fill(keyword);
        if (Object.keys(filters).length) {
          const fold = summary(page, 'Filter by place and duration');
          if (!(await fold.evaluate(node => node.parentElement.open))) await fold.click();
          for (const [name, value] of Object.entries(filters)) {
            const control = page.locator(`[name="${name}"]`);
            if (await control.evaluate(node => node.tagName === 'SELECT')) await control.selectOption(value); else await control.fill(value);
          }
        }
        await button(page, 'Search public trips').click();
        return page.getByRole('group', { name: 'Itineraries results' });
      };
      await pageFor(owner, path, async page => {
        await studioSection(page, 'Trip settings');
        const settings = form(page, 'Save itinerary');
        await settings.locator('select[name="visibility"]').selectOption('Public');
        await button(settings, 'Save itinerary').click();
        await check(page.getByRole('link', { name: /Public view/ })).toBeVisible();
      });
      await pageFor(guest, '/itineraries', async page => {
        let results = await searchFor(page, 'Lantern route ' + suffix);
        await check(results.getByRole('heading', { name: title, exact: true })).toBeVisible();
        results = await searchFor(page, 'Lantern route ' + suffix, { countryCode: 'GB' });
        await check(results.getByText('No public itineraries match this search.', { exact: true })).toBeVisible();
        results = await searchFor(page, 'Lantern route ' + suffix, { countryCode: 'EG', cityId: 'cairo', minDays: '2', maxDays: '2' });
        await check(results.getByRole('heading', { name: title, exact: true })).toBeVisible();
        results = await searchFor(page, 'Lantern route ' + suffix, { countryCode: '', cityId: '', minDays: '3', maxDays: '' });
        await check(results.getByText('No public itineraries match this search.', { exact: true })).toBeVisible();
        // Invalid range is refused in the browser with the typed values kept.
        await searchFor(page, 'Lantern route ' + suffix, { minDays: '5', maxDays: '2' });
        await check(page.getByRole('alert').filter({ hasText: 'Minimum days must be no greater than maximum days.' })).toBeVisible();
        assert.equal(await page.locator('[name="minDays"]').inputValue(), '5');
      });

      const { ctx: reader } = await traveller('cloner');
      let copyId;
      await pageFor(reader, '/itineraries/public/' + plan.id, async page => {
        await check(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
        await check(page.getByRole('link', { name: 'Journey publisher', exact: true })).toBeVisible();
        const [cloned] = await Promise.all([
          page.waitForResponse(r => r.url() === apiUrl(path + '/clone') && r.request().method() === 'POST'),
          button(page, 'Clone to my studio').click()
        ]);
        assert.equal(cloned.status(), 201);
        copyId = (await cloned.json()).id;
        await page.waitForURL(url('/itineraries/' + copyId), { timeout: 60000 });
        await check(page.getByText('Originally by Journey publisher. Copied from Journey publisher.', { exact: true })).toBeVisible();
        await check(page.getByRole('heading', { name: 'Khan el-Khalili', exact: true })).toBeVisible();
      });
      const copy = await request(reader, 'GET', '/itineraries/' + copyId, undefined, 200);
      assert.equal(copy.visibility, 'Private');
      assert.equal(copy.cloneAttribution.originalAuthor.name, author.name);
      assert.notDeepEqual(copy.days.map(d => d.id), plan.days.map(d => d.id));
      await request(reader, 'PATCH', '/itineraries/' + copyId, { title: 'My own lantern copy' }, 200);
      await request(reader, 'DELETE', '/itineraries/' + copyId + '/days/' + copy.days[1].id, { confirmed: true }, 200);
      const source = await request(owner, 'GET', path, undefined, 200);
      assert.deepEqual([source.title, source.days.length], [title, 2], 'Editing the clone must not change the source');

      await request(owner, 'PATCH', path, { visibility: 'Private' }, 200);
      await pageFor(guest, '/itineraries', async page => {
        const results = await searchFor(page, 'Lantern route ' + suffix);
        await check(results.getByText('No public itineraries match this search.', { exact: true })).toBeVisible();
      });
      await request(guest, 'GET', '/itineraries/public/' + plan.id, undefined, 404);
      await pageFor(guest, '/itineraries/public/' + plan.id, async page => {
        await check(page.getByRole('alert')).toBeVisible();
        await check(page.getByRole('heading', { level: 1, name: title })).toHaveCount(0);
      });
    });

    await run('ITN-25 / ITN-26 city-stay hotel dates and outbound/return flight defaults', async () => {
      const { ctx } = await traveller('travel');
      const start = day(75);
      const plan = await trip(ctx, 'Travel defaults', ['EG', 'GB'], start, ['cairo', 'cairo', 'london']);
      await pageFor(ctx, '/itineraries/' + plan.id, async page => {
        await studioSection(page, 'Travel & bookings');
        await expand(summary(page, 'Hotels for a city stay'));
        const hotelForm = page.locator('form').filter({ has: button(page, 'Find hotels') });
        const group = hotelForm.locator('select[name="groupFirstDayId"]');
        await check(group.locator('option')).toHaveCount(2);
        await group.selectOption(plan.days[2].id);
        const [hotels] = await Promise.all([
          page.waitForResponse(r => r.url().startsWith(apiUrl('/itineraries/' + plan.id + '/hotels'))),
          button(hotelForm, 'Find hotels').click()
        ]);
        assert.equal(hotels.status(), 200, await hotels.text());
        await check(page.getByText('Check-in ' + plus(start, 2) + ' · Check-out ' + plus(start, 3), { exact: true })).toBeVisible();
        await group.selectOption(plan.days[0].id);
        await button(hotelForm, 'Find hotels').click();
        await check(page.getByText('Check-in ' + start + ' · Check-out ' + plus(start, 2), { exact: true })).toBeVisible();

        await expand(summary(page, 'Flights to Cairo'));
        const flightForm = page.locator('form').filter({ has: button(page, 'Find flights') });
        assert.equal(await flightForm.locator('input[name="outboundDate"]').inputValue(), start);
        await flightForm.locator('select[name="trip"]').selectOption('RoundTrip');
        assert.equal(await flightForm.locator('input[name="returnDate"]').inputValue(), plus(start, 2));
        await flightForm.locator('select[name="originAirportCode"] option[value="LHR"]').waitFor({ state: 'attached' });
        await flightForm.locator('select[name="originAirportCode"]').selectOption('LHR');
        const [flights] = await Promise.all([
          page.waitForResponse(r => r.url().startsWith(apiUrl('/itineraries/' + plan.id + '/flights'))),
          button(flightForm, 'Find flights').click()
        ]);
        assert.equal(flights.status(), 200, await flights.text());
        const query = new URL(flights.url()).searchParams;
        assert.deepEqual([query.get('outboundDate'), query.get('returnDate'), query.get('trip')], [start, plus(start, 2), 'RoundTrip']);
        await check(page.getByRole('heading', { name: 'Return flights', exact: true })).toBeVisible();
      });
    });

    await run('ITN-28 owner PDF download with Unicode and foreign refusal', async () => {
      const { ctx } = await traveller('pdf');
      const title = 'Café Cairo – رحلة ✓';
      const plan = await trip(ctx, title, ['EG'], day(80), ['cairo']);
      await pageFor(ctx, '/itineraries/' + plan.id, async page => {
        const [download] = await Promise.all([
          page.waitForEvent('download', { timeout: 60000 }),
          button(page, 'Download itinerary PDF').click()
        ]);
        assert.equal(download.suggestedFilename(), 'itinerary-' + plan.id + '.pdf');
        const bytes = await readFile(await download.path());
        assert.equal(bytes.subarray(0, 5).toString('latin1'), '%PDF-');
        const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
        const pdf = await getDocument({ data: new Uint8Array(bytes), useSystemFonts: false }).promise;
        const text = (await (await pdf.getPage(1)).getTextContent()).items.map(item => item.str).join(' ');
        assert.ok(text.includes('Café Cairo'), 'PDF keeps accented Latin text: ' + text.slice(0, 200));
      });
      const { ctx: stranger } = await traveller('pdf-stranger');
      await request(stranger, 'GET', '/itineraries/' + plan.id + '/pdf', undefined, 404);
    });

    await run('BON-02 save, list and remove a public itinerary favourite', async () => {
      const { ctx: owner } = await traveller('favourite-owner');
      const title = 'Favourite route ' + suffix;
      const plan = await trip(owner, title, ['EG'], day(85), ['cairo']);
      await request(owner, 'PATCH', '/itineraries/' + plan.id, { visibility: 'Public' }, 200);
      const { ctx: fan } = await traveller('favourite-fan');
      await pageFor(fan, '/itineraries/public/' + plan.id, async page => {
        const saveForm = form(page, 'Save to favourites');
        await button(saveForm, 'Save to favourites').click();
        await check(saveForm.getByRole('status')).toHaveText('Saved.');
      });
      await pageFor(fan, '/account', async page => {
        const saved = page.locator('#favourites');
        await check(saved.getByRole('link', { name: title, exact: true })).toBeVisible();
        await expand(summary(saved, 'Remove from favourites'));
        await button(saved, 'Confirm removal').click();
        await check(saved.getByText('Your favourite hotels and public itineraries will appear here.', { exact: true })).toBeVisible();
      });
      assert.equal((await request(fan, 'GET', '/favourites?page=1', undefined, 200)).total, 0);
    });

    await run('GEN-05 / GEN-14 phone and tablet layouts without horizontal page scroll', async () => {
      const { ctx } = await traveller('responsive');
      const plan = await trip(ctx, 'Responsive journey', ['EG'], day(90), ['cairo', 'cairo']);
      await request(ctx, 'PATCH', '/itineraries/' + plan.id, { visibility: 'Public' }, 200);
      for (const viewport of [{ width: 375, height: 812 }, { width: 768, height: 1024 }]) {
        for (const path of ['/itineraries', '/itineraries/mine', '/itineraries/' + plan.id, '/itineraries/public/' + plan.id]) {
          await pageFor(ctx, path, async page => {
            await page.locator('h1').first().waitFor();
            const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
            assert.ok(overflow <= 1, `${path} at ${viewport.width}px scrolls sideways by ${overflow}px`);
          }, viewport);
        }
      }
    });

    await run('ITN-07 / GEN-05 pointer drag reorder: persistence, selection, dates, city groups and keyboard cancel', async () => {
      const { ctx } = await traveller('drag');
      const start = day(100);
      const plan = await trip(ctx, 'Drag journey', ['EG', 'GB'], start, ['cairo', 'cairo', 'london']);
      const path = '/itineraries/' + plan.id;
      const [firstCairo, secondCairo, london] = plan.days.map(item => item.id);
      await pageFor(ctx, path, async page => {
        const film = filmstrip(page);
        // Keyboard: Escape cancels a pickup without calling the reorder operation.
        await goToDay(page, 3);
        const grip = button(film, 'Reorder day 3, London');
        const writes = recordRequests(page, 'PATCH');
        // dnd-kit clears its live region after each message, so record every announcement as it is written.
        await page.evaluate(() => {
          window.__dayAnnouncements = [];
          for (const region of document.querySelectorAll('[id^="DndLiveRegion"]')) {
            new MutationObserver(() => {
              const text = region.textContent.trim();
              if (text) window.__dayAnnouncements.push(text);
            }).observe(region, { childList: true, characterData: true, subtree: true });
          }
        });
        const announced = () => page.evaluate(() => window.__dayAnnouncements);
        // If a keyboard step fails, report what reached the page so the cause is visible in CI output (issue #83).
        await page.evaluate(() => {
          window.__dayKeys = [];
          document.addEventListener('keydown', event => window.__dayKeys.push([event.code, Math.round(event.timeStamp), event.defaultPrevented]), true);
        });
        const reportKeyboardState = async label => {
          const cdp = await page.context().newCDPSession(page);
          const { result } = await cdp.send('Runtime.evaluate', { expression: 'document', objectGroup: 'diagnostic' });
          const { listeners } = await cdp.send('DOMDebugger.getEventListeners', { objectId: result.objectId, objectGroup: 'diagnostic' });
          const documentKeydown = [];
          for (const listener of listeners.filter(item => item.type === 'keydown' && item.handler)) {
            const { result: name } = await cdp.send('Runtime.callFunctionOn', { objectId: listener.handler.objectId, functionDeclaration: 'function () { return this.name; }', returnByValue: true });
            documentKeydown.push(name.value);
          }
          await cdp.detach();
          const state = await film.evaluate(region => {
            const strip = region.querySelector('ol');
            const rect = element => { const r = element?.getBoundingClientRect(); return r ? [Math.round(r.left), Math.round(r.right)] : null; };
            return { now: Math.round(performance.now()), keys: window.__dayKeys, announcements: window.__dayAnnouncements,
              active: document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName,
              scrollLeft: strip.scrollLeft, scrollWidth: strip.scrollWidth, clientWidth: strip.clientWidth, strip: rect(strip),
              days: Array.from(strip.children).map(item => rect(item)), transforms: Array.from(strip.children).map(item => item.style.transform),
              reordering: strip.getAttribute('data-reordering'), snap: getComputedStyle(strip).scrollSnapType };
          });
          console.log('KEYBOARD DIAGNOSTIC ' + label + ' ' + JSON.stringify({ documentKeydown, ...state }));
        };
        const cdp = await page.context().newCDPSession(page);
        const sensorListeners = async () => (await documentKeydownListeners(cdp)).filter(name => name === 'handleKeyDown').length;
        assert.equal(await sensorListeners(), 0, 'No keyboard drag may be active before pickup');
        await grip.focus();
        await page.keyboard.press('Space');
        // The KeyboardSensor registers its key listener one task after pickup, and keys sent before that are
        // dropped; wait for the listener itself before sending the next key.
        try { await check.poll(sensorListeners).toBe(1); await check.poll(announced).toEqual(['Over day 3.']); }
        catch (error) { await reportKeyboardState('after pickup failed'); throw error; }
        await check(grip).toHaveAttribute('aria-pressed', 'true');
        await check(film.locator('ol[data-reordering="true"]')).toHaveCount(1);
        await page.keyboard.press('ArrowLeft');
        try { await check.poll(announced).toEqual(['Over day 3.', 'Over day 2.']); }
        catch (error) { await reportKeyboardState('after ArrowLeft failed'); throw error; }
        await page.keyboard.press('Escape');
        await check.poll(announced).toEqual(['Over day 3.', 'Over day 2.', 'Move cancelled.']);
        await check(grip).not.toHaveAttribute('aria-pressed', 'true');
        await check(film.locator('[data-dragging="true"]')).toHaveCount(0);
        // Snapping is restored once the pickup ends.
        await check(film.locator('ol[data-reordering]')).toHaveCount(0);
        // The sensor detaches its key listener once the drag has ended.
        await check.poll(sensorListeners).toBe(0);
        await cdp.detach();
        await page.waitForTimeout(500);
        assert.deepEqual(writes, [], 'A cancelled keyboard move must not reorder days');
        await check(film.getByRole('button', { name: /^Day 01 / })).toContainText('Cairo');
        await check(film.getByRole('button', { name: /^Day 03 / })).toContainText('London');
        const unchanged = await request(ctx, 'GET', path, undefined, 200);
        assert.deepEqual(unchanged.days.map(item => item.id), [firstCairo, secondCairo, london], 'Cancelled move must keep the saved order');

        const dayIds = await pointerDrag(page, grip, film.getByRole('button', { name: /^Day 01 / }));
        assert.deepEqual(dayIds, [london, firstCairo, secondCairo]);
        await check(film.getByRole('status').filter({ hasText: 'Day moved to position 1.' })).toBeVisible();
        // The moved day stays selected and every frame is renumbered from the start date.
        await check(film.locator('[aria-current="date"]')).toContainText('London');
        await check(film.locator('[aria-current="date"]')).toContainText('01');
        await page.reload();
        await check(film.getByRole('button', { name: /^Day 01 / })).toContainText('London');
        await check(film.getByRole('button', { name: /^Day 03 / })).toContainText('Cairo');
      });
      const saved = await request(ctx, 'GET', path, undefined, 200);
      assert.deepEqual(saved.days.map(item => [item.id, item.date]), [[london, start], [firstCairo, plus(start, 1)], [secondCairo, plus(start, 2)]]);
      const budget = await request(ctx, 'GET', path + '/budget-summary', undefined, 200);
      assert.deepEqual(budget.cityGroups.map(group => [group.cityId, group.dayCount]), [['london', 1], ['cairo', 2]]);
    });

    await run('GEN-05 pointer drag at the 10/11-day boundary and at the 60-day limit', async () => {
      const { ctx } = await traveller('drag-limits');
      const plan = await trip(ctx, 'Long drag journey', ['EG'], day(120), Array.from({ length: 60 }, () => 'cairo'));
      const path = '/itineraries/' + plan.id;
      const ids = plan.days.map(item => item.id);
      await pageFor(ctx, path, async page => {
        const film = filmstrip(page);
        await check(film.getByText('60 days', { exact: true })).toBeVisible();
        // At the limit the planner withholds Add day; the API independently refuses a 61st day.
        await check(page.locator('summary').filter({ hasText: 'Add day' })).toHaveCount(0);
        const jump = film.getByRole('combobox', { name: 'Jump to a day', exact: true });
        const frame = position => film.getByRole('button', { name: new RegExp('^Day ' + String(position).padStart(2, '0') + ' ') });

        // Selecting a day scrolls it to the strip's leading edge. Selecting the day before each pair keeps both frames
        // inside the strip, away from the edges where dnd-kit auto-scrolls during a drag.
        await jump.selectOption(ids[8]);
        let order = await pointerDrag(page, button(film, 'Reorder day 11, Cairo'), frame(10));
        assert.deepEqual(order.slice(8, 12), [ids[8], ids[10], ids[9], ids[11]]);
        await check(film.getByRole('status').filter({ hasText: 'Day moved to position 10.' })).toBeVisible();

        await jump.selectOption(ids[57]);
        order = await pointerDrag(page, button(film, 'Reorder day 60, Cairo'), frame(59));
        assert.deepEqual(order.slice(57), [ids[57], ids[59], ids[58]]);
        await check(film.getByRole('status').filter({ hasText: 'Day moved to position 59.' })).toBeVisible();

        await jump.selectOption(ids[0]);
        order = await pointerDrag(page, button(film, 'Reorder day 1, Cairo'), frame(2));
        assert.deepEqual(order.slice(0, 3), [ids[1], ids[0], ids[2]]);
        assert.equal(order.length, 60);
      });
      const saved = (await request(ctx, 'GET', path, undefined, 200)).days.map(item => item.id);
      assert.deepEqual(saved.slice(0, 2), [ids[1], ids[0]]);
      assert.deepEqual(saved.slice(9, 11), [ids[10], ids[9]]);
      assert.deepEqual(saved.slice(58), [ids[59], ids[58]]);
    });

    await run('ITN-12 activity image over 5 MB is rejected and attachments stay unchanged', async () => {
      const { ctx } = await traveller('large-image');
      const plan = await trip(ctx, 'Large image journey', ['EG'], day(130), ['cairo']);
      const path = '/itineraries/' + plan.id;
      const activity = await request(ctx, 'POST', path + '/days/' + plan.days[0].id + '/activities',
        { name: 'Citadel', description: 'Afternoon', time: null, attractionId: null, cost: null }, 201);
      const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#7a4f2a' } }).png().toBuffer();
      const first = await ctx.request.post(apiUrl('/activities/' + activity.id + '/images'), {
        headers: { Origin: webOrigin }, multipart: { file: { name: 'kept.png', mimeType: 'image/png', buffer: png } }
      });
      assert.equal(first.status(), 201, await first.text());
      const images = async () => (await request(ctx, 'GET', path + '/days/' + plan.days[0].id + '/activities?page=1', undefined, 200)).items[0].images.map(image => image.id);
      const before = await images();
      // A real PNG signature followed by padding: 5,300,008 bytes, above the 5,000,000-byte limit.
      const large = Buffer.concat([png.subarray(0, 8), Buffer.alloc(5_300_000, 1)]);
      await pageFor(ctx, path, async page => {
        await expand(page.locator('summary[aria-label="Manage activity: Citadel"]'));
        await expand(summary(page, 'Images (1)'));
        const upload = form(page, 'Upload activity image');
        await upload.locator('input[name="file"]').setInputFiles({ name: 'large.png', mimeType: 'image/png', buffer: large });
        const [rejected] = await Promise.all([
          page.waitForResponse(r => r.url() === apiUrl('/activities/' + activity.id + '/images') && r.request().method() === 'POST'),
          button(upload, 'Upload activity image').click()
        ]);
        assert.equal(rejected.status(), 413);
        assert.equal((await rejected.json()).code, 'IMAGE_TOO_LARGE');
        await check(upload.getByText('Image must not exceed 5,000,000 bytes').first()).toBeVisible();
        await check(summary(page, 'Images (1)')).toBeVisible();
      });
      assert.deepEqual(await images(), before);
    });

    await run('ITN-12 / ITN-14 inline image and budget-entry removal require the confirmation tick', async () => {
      const { ctx } = await traveller('inline-removal');
      const plan = await trip(ctx, 'Inline removal journey', ['EG'], day(140), ['cairo']);
      const path = '/itineraries/' + plan.id;
      const dayId = plan.days[0].id;
      const activity = await request(ctx, 'POST', path + '/days/' + dayId + '/activities',
        { name: 'Khan market', description: 'Evening', time: null, attractionId: null, cost: null }, 201);
      const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#1f5f4a' } }).png().toBuffer();
      const uploaded = await ctx.request.post(apiUrl('/activities/' + activity.id + '/images'), {
        headers: { Origin: webOrigin }, multipart: { file: { name: 'market.png', mimeType: 'image/png', buffer: png } }
      });
      assert.equal(uploaded.status(), 201, await uploaded.text());
      await request(ctx, 'POST', path + '/days/' + dayId + '/budgets', { category: 'Food', description: 'Street food', amount: '12.00', currency: 'USD' }, 201);
      await pageFor(ctx, path, async page => {
        const deletes = recordRequests(page, 'DELETE');
        await expand(page.locator('summary[aria-label="Manage activity: Khan market"]'));
        await expand(summary(page, 'Images (1)'));
        await expand(summary(page, 'Remove image 1'));
        await unconfirmedSubmitIsBlocked(page, form(page, 'Remove image 1'), 'Remove image 1', deletes);
        await check(summary(page, 'Images (1)')).toBeVisible();
        const removeImage = form(page, 'Remove image 1');
        await removeImage.getByRole('checkbox').check();
        await confirmedInlineRemoval(page, button(removeImage, 'Remove image 1'));
        await check(summary(page, 'Images (0)')).toBeVisible();

        const cairo = page.getByRole('region', { name: 'Day 1, Cairo' });
        await expand(summary(cairo, 'Delete budget entry'));
        await unconfirmedSubmitIsBlocked(page, form(cairo, 'Delete budget entry'), 'Delete budget entry', deletes);
        await check(cairo.getByText('USD 12.00', { exact: true })).toBeVisible();
        const removeEntry = form(cairo, 'Delete budget entry');
        await removeEntry.getByRole('checkbox').check();
        await confirmedInlineRemoval(page, button(removeEntry, 'Delete budget entry'));
        await check(cairo.getByText('USD 12.00', { exact: true })).toHaveCount(0);
      });
      const activities = await request(ctx, 'GET', path + '/days/' + dayId + '/activities?page=1', undefined, 200);
      assert.equal(activities.items[0].images.length, 0);
      assert.equal((await request(ctx, 'GET', path + '/days/' + dayId + '/budgets?page=1', undefined, 200)).total, 0);
    });

    await run('GEN-14 budget loading, failure and retry states with controlled delays', async () => {
      const { ctx } = await traveller('states');
      const plan = await trip(ctx, 'States journey', ['EG'], day(150), ['cairo']);
      const path = '/itineraries/' + plan.id;
      await request(ctx, 'POST', path + '/days/' + plan.days[0].id + '/budgets', { category: 'Food', description: 'Lunch', amount: '30.00', currency: 'USD' }, 201);
      const page = await ctx.newPage();
      try {
        await page.setViewportSize({ width: 1440, height: 900 });
        const summaryRoute = apiUrl(path + '/budget-summary') + '**';
        let releaseSummary;
        const held = new Promise(resolve => { releaseSummary = resolve; });
        // Controlled delay: hold the real response until the loading state has been asserted.
        await page.route(summaryRoute, async route => { await held; await route.continue(); });
        await page.goto(url(path), { timeout: 120000 });
        const panel = page.getByRole('complementary', { name: 'Trip budget' });
        await check(panel.getByRole('status').filter({ hasText: 'Loading…' })).toBeVisible();
        releaseSummary();
        await check(panel.getByText('1500.00', { exact: true })).toBeVisible();
        await page.unroute(summaryRoute);

        // Controlled failure: the next summary read fails, then Retry loading recovers with real data.
        await page.route(summaryRoute, route => route.fulfill({ status: 500, contentType: 'application/json',
          body: JSON.stringify({ code: 'HTTP_500', message: 'Simulated summary outage', requestId: 'qa-simulated' }) }));
        await page.reload();
        await check(panel.getByRole('alert')).toBeVisible();
        const retry = button(panel, 'Retry loading');
        await check(retry).toBeVisible();
        await page.unroute(summaryRoute);
        await retry.click();
        await check(panel.getByText('1500.00', { exact: true })).toBeVisible();
        await check(panel.getByRole('alert')).toHaveCount(0);
      } finally {
        await page.close();
      }
    });
  } finally {
    await Promise.allSettled(contexts.map(ctx => ctx.close()));
  }
  if (failures.length) throw new AggregateError(failures, 'Journey Studio acceptance failed: ' + failures.map(f => f.message).join('; '));
  console.log('Journey Studio acceptance passed (issue #83)');
}
